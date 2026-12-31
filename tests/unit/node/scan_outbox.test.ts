/**
 * The scan outbox (src/capture/scan-outbox.ts): the state machine, and the queue run against an in-memory store and a
 * fake server. A scan is kept before it is sent, sent again until the server holds it, answered from the server's
 * replay when a reply was lost, and never deleted by the queue because the server refused it.
 *
 * The page's IndexedDB store and its upload are in tests/unit/node/scan_outbox_page.test.ts.
 *
 * Run: npm run test:scan-outbox
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DESTINATION_WAIT,
  UNBOUND_WAIT,
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  MAX_ROOM_TRIES,
  MAX_SYNC_TRIES,
  SYNCED_KEPT,
  UPLOAD_MAX_GLB_BYTES,
  backoffMs,
  createScanOutbox,
  nextRecord,
  rowArea,
  rowPlace,
  rowRoom,
  scanOutboxStateText,
  uploadKeyOf,
  verdictOf,
  waitingRoomsOf,
  type CapturedScan,
  type ScanBody,
  type ScanOutboxEnv,
  type ScanOutboxRecord,
  type ScanOutboxStore,
} from '../../../src/capture/scan-outbox.ts'
import { HELD_RETRY_MS, type QueueNotice } from '../../../src/page-upload-queue.ts'
import { destinationGuard, sameDestination } from '../../../src/shared/scan-destination.ts'
import type { NewRoom, RoomAnswer } from '../../../src/project/new-room.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────────

const original = { server: 'https://home.example', subject: 'original' }
const T0 = Date.UTC(2026, 11, 13, 9, 0, 0)

function row(overrides: Partial<ScanOutboxRecord> = {}): ScanOutboxRecord {
  return {
    destination: original,
    localId: 'scan-1-abc',
    filename: 'room-scan-a.glb',
    createdAt: T0,
    updatedAt: T0,
    sizeBytes: 16,
    objectIds: [],
    scanKey: 'entry-1',
    autoSaved: false,
    uploadKey: 'sess-abc:scan-1-abc',
    state: 'queued',
    attempts: 0,
    nextAttemptAt: 0,
    reason: null,
    serverFilename: null,
    syncedAt: null,
    ...overrides,
  }
}

const body = (size = 16, tag = 'a'): ScanBody => ({
  glb: new Uint8Array(size).fill(tag.charCodeAt(0)),
  metadata: JSON.stringify({ scanName: `room-scan-${tag}`, detectionCount: 1 }),
  roomPlan: null,
  crops: [{ objectId: 'obj-1', jpeg: new Uint8Array([1, 2, 3]) }],
})

const scan = (tag = 'a', overrides: Partial<CapturedScan> = {}): CapturedScan => ({
  filename: `room-scan-${tag}.glb`,
  destination: original,
  sessionId: 'sess-abc',
  scanKey: 'entry-1',
  autoSaved: false,
  objectIds: ['obj-1'],
  body: body(16, tag),
  ...overrides,
})

const json = (status: number, value: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } })

const noAnswer = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch')
}
const queuedOffline = (): Response =>
  new Response(JSON.stringify({ ok: false, queuedOffline: true }), { status: 202, headers: { 'X-Companion-Queued-Offline': '1' } })

/** An in-memory store with the same rules as the IndexedDB one: a row never overwrites, and a body is kept beside its row. */
function memoryStore() {
  const rows = new Map<string, ScanOutboxRecord>()
  const bodies = new Map<string, ScanBody>()
  const store: ScanOutboxStore = {
    async list() {
      return [...rows.values()].map((record) => structuredClone(record))
    },
    async add(record, scanBody, replaces) {
      if (rows.has(record.localId)) throw new Error('ConstraintError: the row already exists')
      if (replaces !== undefined) {
        rows.delete(replaces)
        bodies.delete(replaces)
      }
      rows.set(record.localId, structuredClone(record))
      bodies.set(record.localId, structuredClone(scanBody))
    },
    async body(localId) {
      const found = bodies.get(localId)
      return found ? structuredClone(found) : null
    },
    async put(record) {
      rows.set(record.localId, structuredClone(record))
    },
    async dropCrops(localId) {
      const found = bodies.get(localId)
      if (!found?.crops.length) return false
      bodies.set(localId, { ...found, crops: [] })
      return true
    },
    async dropBody(localId) {
      bodies.delete(localId)
    },
    async remove(localId) {
      rows.delete(localId)
      bodies.delete(localId)
    },
  }
  return { store, rows, bodies }
}

/** Lets every queued promise and write settle. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

interface Sent {
  filename: string
  uploadKey: string
  body: ScanBody
  /** Whether the try was asked to report its bytes. */
  progress: boolean
}

/** A page with an outbox: its clock, its connection, its server, and what it tells the person. */
function harness(options: { online?: boolean; random?: number; maxGlbBytes?: number; store?: ReturnType<typeof memoryStore>; run?: string } = {}) {
  const memory = options.store ?? memoryStore()
  const { run } = options
  let now = T0
  let online = options.online ?? true
  let there = true
  let healthAsks = 0
  const sent: Sent[] = []
  const asked: NewRoom[] = []
  let place: (room: NewRoom, call: number) => Promise<RoomAnswer> = async (room) => ({ kind: 'room', areaId: room.area.areaId })
  const notices: QueueNotice[] = []
  const synced: ScanOutboxRecord[] = []
  let answer: (sent: Sent, call: number) => Promise<Response> = async () => json(200, { filename: 'server-1.glb', size: 16, job: 'job-1' })
  let ids = 0
  const env: ScanOutboxEnv = {
    store: memory.store,
    verifyDestination: async () => true,
    destinationCurrent: () => true,
    send: async (scanBody, filename, uploadKey, onProgress) => {
      onProgress?.(scanBody.glb.byteLength, scanBody.glb.byteLength)
      const attempt: Sent = { filename, uploadKey, body: scanBody, progress: onProgress !== undefined }
      sent.push(attempt)
      return answer(attempt, sent.length)
    },
    addRoom: async (room) => {
      asked.push(room)
      return place(room, asked.length)
    },
    online: () => online,
    serverAnswers: async () => {
      healthAsks += 1
      return online && there
    },
    now: () => now,
    random: () => options.random ?? 0.5,
    newId: (at) => {
      ids += 1
      return `scan-${at}-${ids}`
    },
    notify: (notice) => notices.push(notice),
    synced: (record) => synced.push(record),
    maxGlbBytes: options.maxGlbBytes,
    ...(run !== undefined ? { run: () => run } : {}),
  }
  const outbox = createScanOutbox(env)
  return {
    outbox,
    env,
    memory,
    sent,
    asked,
    notices,
    synced,
    setOnline: (value: boolean) => {
      online = value
    },
    /** The server is there, or it is away while the phone says it is online. */
    setServerThere: (value: boolean) => {
      there = value
    },
    healthAsks: () => healthAsks,
    advance: (ms: number) => {
      now += ms
    },
    answerWith: (fn: (sent: Sent, call: number) => Promise<Response>) => {
      answer = fn
    },
    placeAnswers: (fn: (room: NewRoom, call: number) => Promise<RoomAnswer>) => {
      place = fn
    },
  }
}

/**
 * The server, as far as a replay goes: a repeat with the same key and bytes gets the first reply and stores nothing,
 * as server/scan_upload_replay.ts does within its window.
 */
function fakeServer() {
  const replies = new Map<string, Record<string, unknown>>()
  let stored = 0
  const answer = async (attempt: Sent): Promise<Response> => {
    const fingerprint = `${attempt.uploadKey}\n${attempt.body.metadata}\n${attempt.body.glb.byteLength}:${attempt.body.glb[0]}`
    const replay = replies.get(fingerprint)
    if (replay) return json(200, replay, { 'Idempotent-Replayed': 'true' })
    stored += 1
    const reply = { filename: `1765-${stored}_${attempt.filename}`, size: attempt.body.glb.byteLength, job: `job-${stored}` }
    replies.set(fingerprint, reply)
    return json(200, reply)
  }
  return { answer, stored: () => stored }
}

// ── The state machine ─────────────────────────────────────────────────────────────────────────────

test('a row moves from sending to synced, and nothing moves a synced row', () => {
  const sending = nextRecord(row({ state: 'queued' }), { type: 'sending', at: T0 })
  assert.equal(sending.state, 'uploading')
  const synced = nextRecord(sending, { type: 'synced', filename: 'server-1.glb', at: T0 + 5 })
  assert.equal(synced.state, 'synced')
  assert.equal(synced.serverFilename, 'server-1.glb')
  assert.equal(synced.attempts, 0)
  assert.throws(() => nextRecord(synced, { type: 'sending', at: T0 }), /not a change from synced/)
  assert.throws(() => nextRecord(synced, { type: 'retry', at: T0 }), /not a change from synced/)
})

test('a send can only start from local or queued, and an answer can only come from uploading', () => {
  assert.throws(() => nextRecord(row({ state: 'uploading' }), { type: 'sending', at: T0 }))
  assert.throws(() => nextRecord(row({ state: 'failed' }), { type: 'sending', at: T0 }))
  assert.throws(() => nextRecord(row({ state: 'queued' }), { type: 'synced', filename: 'x.glb', at: T0 }))
  assert.throws(() => nextRecord(row({ state: 'local' }), { type: 'tried-again', reason: 'x', delayMs: 1, at: T0 }))
})

test('a scan can be refused before any try, and a synced scan is never refused or sent again', () => {
  const refused = nextRecord(row({ state: 'queued' }), { type: 'refused', reason: 'too large to send', at: T0 })
  assert.equal(refused.state, 'failed')
  assert.throws(() => nextRecord(row({ state: 'synced' }), { type: 'refused', reason: 'x', at: T0 }))
})

test('waiting for a connection is not a failed try: the count stays, and the row is due as soon as the phone is online', () => {
  const uploading = row({ state: 'uploading', attempts: 2, nextAttemptAt: T0 + 999 })
  const waiting = nextRecord(uploading, { type: 'waiting', at: T0 })
  assert.equal(waiting.state, 'queued')
  assert.equal(waiting.attempts, 2)
  assert.equal(waiting.nextAttemptAt, 0)
})

test('a scan waits for the server from before a try too, and never once it is on the server or failed', () => {
  for (const state of ['local', 'queued'] as const) {
    const waiting = nextRecord(row({ state, attempts: 1, reason: DESTINATION_WAIT }), { type: 'waiting', at: T0 })
    assert.equal(waiting.state, 'queued')
    assert.equal(waiting.attempts, 1)
    assert.equal(waiting.reason, 'waiting for a connection')
  }
  assert.throws(() => nextRecord(row({ state: 'synced' }), { type: 'waiting', at: T0 }), /not a change from synced/)
  assert.throws(() => nextRecord(row({ state: 'failed' }), { type: 'waiting', at: T0 }), /not a change from failed/)
})

test('an interrupted send is due again, with its count and its key kept', () => {
  const back = nextRecord(row({ state: 'uploading', attempts: 1 }), { type: 'interrupted', at: T0 })
  assert.equal(back.state, 'queued')
  assert.equal(back.attempts, 1)
  assert.equal(back.uploadKey, 'sess-abc:scan-1-abc')
})

test('a failed try is counted and due after its wait', () => {
  const tried = nextRecord(row({ state: 'uploading' }), { type: 'tried-again', reason: 'the server did not take it (503)', delayMs: 15_000, at: T0 })
  assert.equal(tried.state, 'queued')
  assert.equal(tried.attempts, 1)
  assert.equal(tried.nextAttemptAt, T0 + 15_000)
  assert.equal(tried.reason, 'the server did not take it (503)')
})

test('the wait starts at 15 s, doubles, and stops at 30 min, give or take a fifth', () => {
  assert.equal(BACKOFF_FIRST_MS, 15_000)
  assert.equal(BACKOFF_MAX_MS, 30 * 60_000)
  const waits = [1, 2, 3, 4, 5].map((attempts) => backoffMs(attempts, 0.5))
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 240_000])
  assert.equal(backoffMs(20, 0.5), BACKOFF_MAX_MS)
  assert.equal(backoffMs(1, 0), Math.round(15_000 * 0.8))
  assert.ok(backoffMs(1, 0.999) <= Math.round(15_000 * 1.2))
})

test('the count of failed tries ends at MAX_SYNC_TRIES, and the row is then failed with that count and the last reason', () => {
  let current = row({ state: 'uploading' })
  for (let n = 1; n < MAX_SYNC_TRIES; n++) {
    current = nextRecord(current, { type: 'tried-again', reason: 'could not reach the server', delayMs: 1, at: T0 })
    assert.equal(current.state, 'queued', `try ${n} is still queued`)
    current = nextRecord(current, { type: 'sending', at: T0 })
  }
  const last = nextRecord(current, { type: 'tried-again', reason: 'could not reach the server', delayMs: 1, at: T0 })
  assert.equal(MAX_SYNC_TRIES, 24)
  assert.equal(last.state, 'failed')
  assert.equal(last.attempts, MAX_SYNC_TRIES)
  assert.equal(last.reason, `gave up after ${MAX_SYNC_TRIES} tries: could not reach the server`)
})

test('a retry starts a failed row again with its count reset, and a queued row is due now', () => {
  const failed = row({ state: 'failed', attempts: 24, reason: 'the server refused it (400)' })
  const again = nextRecord(failed, { type: 'retry', at: T0 })
  assert.equal(again.state, 'queued')
  assert.equal(again.attempts, 0)
  assert.equal(again.reason, null)
  const due = nextRecord(row({ state: 'queued', nextAttemptAt: T0 + 60_000 }), { type: 'retry', at: T0 })
  assert.equal(due.state, 'queued')
  assert.equal(due.nextAttemptAt, 0)
  assert.throws(() => nextRecord(row({ state: 'uploading' }), { type: 'retry', at: T0 }))
})

test('a scan kept with no connection is due now when it is retried, and a scan on the server or being sent is not', () => {
  const again = nextRecord(row({ state: 'local', nextAttemptAt: T0 + 60_000 }), { type: 'retry', at: T0 })
  assert.equal(again.state, 'local')
  assert.equal(again.nextAttemptAt, 0)
  assert.throws(() => nextRecord(row({ state: 'synced' }), { type: 'retry', at: T0 }))
})

test('a refusal marks the row failed with its reason, and leaves its count as it was', () => {
  const refused = nextRecord(row({ state: 'uploading' }), { type: 'refused', reason: 'the server refused it (400)', at: T0 })
  assert.equal(refused.state, 'failed')
  assert.equal(refused.reason, 'the server refused it (400)')
})

// ── What the server's answer means ────────────────────────────────────────────────────────────────

test('a 2xx that names the file is the server holding the scan, a replayed reply included', async () => {
  assert.deepEqual(await verdictOf(json(200, { filename: 'server-1.glb' })), { kind: 'synced', filename: 'server-1.glb' })
  assert.deepEqual(await verdictOf(json(200, { filename: 'server-1.glb' }, { 'Idempotent-Replayed': 'true' })), { kind: 'synced', filename: 'server-1.glb' })
})

test('a 2xx with no file name is tried again, not taken for the scan being held', async () => {
  assert.equal((await verdictOf(json(200, {}))).kind, 'tried-again')
  assert.equal((await verdictOf(new Response('not json', { status: 200 }))).kind, 'tried-again')
})

test('a queued-offline answer is a wait, not a send', async () => {
  assert.deepEqual(await verdictOf(queuedOffline()), { kind: 'waiting' })
})

test('401, 403, 408, 429 and 5xx are tried again, the way the worker retries them', async () => {
  for (const status of [401, 403, 408, 429, 500, 503]) {
    const verdict = await verdictOf(json(status, { error: 'x' }))
    assert.equal(verdict.kind, 'tried-again', `${status} is tried again`)
    assert.equal(verdict.kind === 'tried-again' ? verdict.status : 0, status)
  }
})

test('413 and every other refusal are kept as failed, with the reason; 413 names the limit the server gave', async () => {
  const large = await verdictOf(json(413, { error: 'scan exceeds', maxBytes: 300_000_000 }))
  assert.equal(large.kind, 'refused')
  assert.equal(large.kind === 'refused' && large.reason, 'too large for the server (it takes up to 300 MB)')
  const bad = await verdictOf(json(400, { error: 'Missing file field' }))
  assert.deepEqual(bad, { kind: 'refused', reason: 'the server refused it (400)', status: 400 })
})

// ── The upload key ────────────────────────────────────────────────────────────────────────────────

test('the key names the session, or no-session, then the row id', () => {
  assert.equal(uploadKeyOf('sess-abc', 'scan-1-abc'), 'sess-abc:scan-1-abc')
  assert.equal(uploadKeyOf(null, 'scan-1-abc'), 'no-session:scan-1-abc')
  assert.equal(uploadKeyOf('has a space', 'scan-1-abc'), 'no-session:scan-1-abc', 'a session the server cannot read as a header is not sent')
  assert.equal(uploadKeyOf('s'.repeat(101), 'scan-1-abc'), 'no-session:scan-1-abc')
})

test('every key the outbox sends is a printable header under the server\'s length limit', async () => {
  const limits = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/scan-contract/limits.json'), 'utf8')) as { uploadKeyMaxChars: number }
  const h = harness({ online: true })
  await h.outbox.capture(scan('a', { sessionId: 's'.repeat(100) }))
  const key = h.sent[0]!.uploadKey
  assert.ok(key.length <= limits.uploadKeyMaxChars)
  assert.match(key, /^[\x21-\x7e]+$/)
})

// ── The queue ─────────────────────────────────────────────────────────────────────────────────────

test('online, a captured scan is kept, sent once with its key, reported as uploaded, and its bytes are dropped', async () => {
  const h = harness({ online: true })
  const result = await h.outbox.capture(scan('a'))
  assert.deepEqual(result, { outcome: 'uploaded', filename: 'server-1.glb' })
  assert.equal(h.sent.length, 1)
  assert.match(h.sent[0]!.uploadKey, /^sess-abc:scan-/)
  await settle()
  const [record] = await h.outbox.list()
  assert.equal(record!.state, 'synced')
  assert.equal(h.memory.bodies.size, 0, 'the server holds it, so the phone keeps no copy of the bytes')
  assert.deepEqual(h.synced, [], 'the export that sent it already told the tags, so the background does not')
  assert.deepEqual(h.notices, [], 'the export reports its own result; no queue notice for it')
})

test('offline, a captured scan is kept as local, nothing is sent, and the page is told it is queued', async () => {
  const h = harness({ online: false })
  const result = await h.outbox.capture(scan('a'))
  assert.equal(result.outcome, 'queued')
  assert.equal(h.sent.length, 0)
  const [record] = await h.outbox.list()
  assert.equal(record!.state, 'local')
  assert.equal(h.memory.bodies.size, 1, 'the bytes are kept before anything else happens')
  assert.deepEqual(h.notices, [{ type: 'offline-queued', queueId: record!.localId, url: '/upload-scan', method: 'POST', kind: 'scan' }])
})

test('reconnect: the next pass sends a local scan once, and tells the page it is on the server now', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('a'))
  h.setOnline(true)
  await h.outbox.flush('online')
  assert.equal(h.sent.length, 1)
  const [record] = await h.outbox.list()
  assert.equal(record!.state, 'synced')
  assert.equal(h.memory.bodies.size, 0)
  assert.deepEqual(h.notices.filter((n) => n.type === 'offline-flushed').map((n) => n.queueId), [record!.localId])
  assert.equal(h.synced.length, 1)
  assert.equal(h.synced[0]!.serverFilename, 'server-1.glb')
  assert.deepEqual(h.synced[0]!.objectIds, ['obj-1'], 'the tags travel with the scan, for the page to record')
})

test('a scan kept offline is sent now from the list once the phone is back, without waiting for the next pass', async () => {
  const h = harness({ online: false })
  const kept = await h.outbox.capture(scan('a'))
  const id = kept.outcome === 'queued' ? kept.localId : ''
  h.setOnline(true)
  assert.equal(await h.outbox.retry(id), true)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 1)
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
})

test('a server that does not answer keeps the scan queued, and the next try waits for its wait', async () => {
  const h = harness({ online: true })
  h.answerWith(async () => json(503, { error: 'busy' }))
  const result = await h.outbox.capture(scan('a'))
  assert.equal(result.outcome, 'queued')
  const [record] = await h.outbox.list()
  assert.equal(record!.state, 'queued')
  assert.equal(record!.attempts, 1)
  assert.equal(record!.reason, 'the server did not take it (503)')
  h.answerWith(async () => json(200, { filename: 'server-1.glb' }))
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 1, 'the wait has not passed, so nothing is sent')
  h.advance(15_000)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 2)
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
})

test('an upload that breaks off with the server there is counted; nothing is tried while the phone is offline', async () => {
  const h = harness({ online: true })
  h.answerWith(noAnswer)
  await h.outbox.capture(scan('a'))
  const [record] = await h.outbox.list()
  assert.equal(record!.attempts, 1, 'the server answered its health check, so the upload is what failed')
  assert.equal(record!.reason, 'could not reach the server')
  assert.equal(record!.nextAttemptAt, T0 + 15_000)
  h.setOnline(false)
  h.advance(60 * 60_000)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 1, 'offline, nothing is tried')
  assert.equal((await h.outbox.list())[0]!.attempts, 1)
})

// ── A server that is away while the phone says it is online (a VPN keeps it so with Wi-Fi and data off) ──

test('a scan saved with the server away goes on the first pass after it is back, with no wait to sit out', async () => {
  const h = harness({ online: true })
  h.setServerThere(false)
  h.answerWith(noAnswer)
  assert.equal((await h.outbox.capture(scan('a'))).outcome, 'queued')
  let [record] = await h.outbox.list()
  assert.equal(record!.state, 'queued')
  assert.equal(record!.attempts, 0, 'a server that is away is not a failed try')
  assert.equal(record!.nextAttemptAt, 0)
  h.setServerThere(true)
  h.answerWith(async () => json(200, { filename: 'server-1.glb' }))
  await h.outbox.flush('timer')
  ;[record] = await h.outbox.list()
  assert.equal(record!.state, 'synced', 'no time has passed, so a wait would have kept it')
  assert.equal(h.sent.length, 1, 'the one upload is made to a server that is there')
})

test('a day with the server away sends nothing, counts nothing and never gives the scan up', async () => {
  const h = harness({ online: true })
  h.setServerThere(false)
  h.answerWith(noAnswer)
  await h.outbox.capture(scan('a'))
  for (let waited = 0; waited < 24 * 60 * 60_000; waited += BACKOFF_MAX_MS) {
    h.advance(BACKOFF_MAX_MS)
    await h.outbox.flush('timer')
  }
  const [record] = await h.outbox.list()
  assert.equal(h.sent.length, 0, 'the scan is not uploaded to a server that does not answer')
  assert.equal(h.healthAsks(), 1 + 48, 'it is asked for a sign of life instead')
  assert.equal(record!.state, 'queued')
  assert.equal(record!.attempts, 0)
  assert.equal(h.notices.some((n) => n.type === 'offline-gave-up'), false)
})

test('a proxy that answers for a server that is away is a wait too', async () => {
  const h = harness({ online: true })
  h.setServerThere(false)
  h.answerWith(async () => json(502, { error: 'bad gateway' }))
  await h.outbox.capture(scan('a'))
  const [record] = await h.outbox.list()
  assert.equal(record!.attempts, 0)
  assert.equal(record!.reason, 'waiting for a connection')
})

test('an upload that breaks off after the server answered is counted, so one that ends every time does not go on for ever', async () => {
  const h = harness({ online: true })
  h.setServerThere(false)
  h.answerWith(noAnswer)
  await h.outbox.capture(scan('a'))
  h.setServerThere(true)
  // The server goes down with each upload it is sent, as one that runs out of memory does.
  h.answerWith(async () => {
    h.setServerThere(false)
    throw new TypeError('Failed to fetch')
  })
  await h.outbox.flush('timer')
  const [record] = await h.outbox.list()
  assert.equal(record!.attempts, 1)
  h.setServerThere(true)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 1, 'its wait has not passed')
})

test('with several scans kept, the server is asked once and the others wait with the first', async () => {
  const h = harness({ online: false })
  for (const name of ['a', 'b', 'c']) await h.outbox.capture(scan(name))
  h.setOnline(true)
  h.setServerThere(false)
  h.answerWith(noAnswer)
  await h.outbox.flush('online')
  assert.equal(h.healthAsks(), 1)
  await h.outbox.flush('timer')
  assert.equal(h.healthAsks(), 2)
  assert.equal(h.sent.length, 0)
  h.setServerThere(true)
  h.answerWith(async (attempt) => json(200, { filename: `server-${attempt.filename}` }))
  await h.outbox.flush('timer')
  assert.deepEqual((await h.outbox.list()).map((row) => row.state), ['synced', 'synced', 'synced'])
})

test('a scan that waits for the server says so in the list, after Try again too and the timer leaves its row alone', async () => {
  const h = harness({ online: true })
  h.answerWith(async () => json(400, { error: 'no' }))
  await h.outbox.capture(scan('a'))
  const [refused] = await h.outbox.list()
  assert.equal(refused!.state, 'failed')
  h.setServerThere(false)
  await h.outbox.retry(refused!.localId)
  await settle()
  const [waiting] = await h.outbox.list()
  assert.equal(waiting!.state, 'queued')
  assert.equal(waiting!.reason, 'waiting for a connection')
  let changes = 0
  h.outbox.subscribe(() => { changes += 1 })
  await h.outbox.flush('timer')
  assert.equal(changes, 0, 'Home reads its places again on each change, so a wait makes none')
})

test('a walk discarded while the server is asked is not sent', async () => {
  const h = harness({ online: true })
  h.env.serverAnswers = async () => {
    await h.outbox.discardAutosaves('walk-1')
    return true
  }
  await h.outbox.capture(scan('a', { scanKey: 'walk-1', autoSaved: true }))
  assert.equal(h.sent.length, 0)
})

test('a pass with nothing due does not ask the server anything', async () => {
  const h = harness({ online: true })
  await h.outbox.flush('timer')
  h.answerWith(async () => json(503, { error: 'busy' }))
  await h.outbox.capture(scan('a'))
  const asks = h.healthAsks()
  await h.outbox.flush('timer')
  assert.equal(h.healthAsks(), asks, 'its one scan waits out a counted failure')
})

test('a health check that throws is a server that is away', async () => {
  const h = harness({ online: true })
  h.env.serverAnswers = async () => {
    throw new TypeError('Failed to fetch')
  }
  h.answerWith(noAnswer)
  await h.outbox.capture(scan('a'))
  assert.equal((await h.outbox.list())[0]!.attempts, 0)
})

test('a scan the server refuses is kept as failed with its bytes, and no timer sends it again', async () => {
  const h = harness({ online: true })
  h.answerWith(async () => json(413, { error: 'scan exceeds', maxBytes: 300_000_000 }))
  const result = await h.outbox.capture(scan('a'))
  assert.equal(result.outcome, 'failed')
  assert.equal(result.outcome === 'failed' && result.localId !== null, true, 'the scan is still on the phone, so the export can say so')
  assert.equal(h.memory.bodies.size, 1)
  h.advance(24 * 60 * 60_000)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 1, 'the same bytes would get the same answer, so the outbox does not send them again by itself')
  const [record] = await h.outbox.list()
  assert.equal(record!.state, 'failed')
  assert.match(record!.reason ?? '', /too large for the server/)
})

test('a 401, 403, 408 or 429 keeps the scan queued to be tried again, rather than refused', async () => {
  for (const status of [401, 403, 408, 429]) {
    const h = harness({ online: true })
    h.answerWith(async () => json(status, { error: 'x' }))
    const result = await h.outbox.capture(scan('a'))
    assert.equal(result.outcome, 'queued', `${status} is tried again`)
    assert.equal((await h.outbox.list())[0]!.state, 'queued')
  }
})

test('a 401 or 403 is a sign-in wait: not counted, tried again 15 minutes on, and tried at once when the person is back from signing in', async () => {
  for (const status of [401, 403]) {
    const h = harness({ online: true })
    h.answerWith(async () => json(status, { error: 'sign in' }))
    const result = await h.outbox.capture(scan('a'))
    assert.equal(result.outcome, 'queued', `${status}: kept, not failed`)
    assert.equal(result.outcome === 'queued' && result.heldForSignIn, true, `${status}: the page is told the person must sign in`)
    const [held] = await h.outbox.list()
    assert.equal(held!.state, 'queued')
    assert.equal(held!.attempts, 0, 'a sign-in wait is not a counted failure')
    assert.equal(scanOutboxStateText(held!), status === 403 ? DESTINATION_WAIT : 'Saved on this phone. It is sent after you sign in.')
    h.advance(HELD_RETRY_MS - 1)
    await h.outbox.flush('timer')
    assert.equal(h.sent.length, 1, 'not tried again before 15 minutes')
    h.advance(1)
    await h.outbox.flush('timer')
    assert.equal(h.sent.length, 2, 'tried again at 15 minutes')
    assert.deepEqual(h.notices, [], 'a sign-in wait tells the page nothing: the export and the list say it')
    h.answerWith(async () => json(200, { filename: 'server-2.glb' }))
    await h.outbox.flush('retry')
    assert.equal((await h.outbox.list())[0]!.state, 'synced', 'tried at once when the person is back from signing in')
  }
})

test('a scan larger than the largest one the app sends is refused without a send', async () => {
  const h = harness({ online: true, maxGlbBytes: 8 })
  const result = await h.outbox.capture(scan('a'))
  assert.equal(result.outcome, 'failed')
  assert.equal(h.sent.length, 0, 'nothing is sent that the server would refuse')
  assert.match((await h.outbox.list())[0]!.reason ?? '', /too large to send/)
  assert.equal(UPLOAD_MAX_GLB_BYTES, 290_000_000, 'the default is the contract limit, not a guess')
})

test('after 24 counted failures the scan is failed, and a retry sends it again', async () => {
  const h = harness({ online: true })
  h.answerWith(async () => json(503, { error: 'busy' }))
  await h.outbox.capture(scan('a'))
  for (let n = 1; n < MAX_SYNC_TRIES; n++) {
    h.advance(BACKOFF_MAX_MS)
    await h.outbox.flush('timer')
  }
  const [failed] = await h.outbox.list()
  assert.equal(failed!.state, 'failed')
  assert.equal(failed!.attempts, MAX_SYNC_TRIES)
  assert.ok(failed!.reason?.startsWith(`gave up after ${MAX_SYNC_TRIES} tries`))
  assert.ok(h.notices.some((n) => n.type === 'offline-gave-up'), 'the page says so, with the count')
  assert.equal(h.memory.bodies.size, 1, 'a scan the tries ran out on is still on the phone')
  h.answerWith(async () => json(200, { filename: 'server-2.glb' }))
  assert.equal(await h.outbox.retry(failed!.localId), true)
  await settle()
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
})

test('a duplicate: a reply lost after the server stored the scan is answered from its replay, and the scan is stored once', async () => {
  const server = fakeServer()
  const h = harness({ online: true })
  let calls = 0
  h.answerWith(async (attempt) => {
    calls += 1
    const reply = await server.answer(attempt)
    if (calls === 1) throw new TypeError('Failed to fetch') // the server stored it; the reply never arrived
    return reply
  })
  const first = await h.outbox.capture(scan('a'))
  assert.equal(first.outcome, 'queued')
  assert.equal(server.stored(), 1)
  h.advance(15_000)
  await h.outbox.flush('timer')
  assert.equal(h.sent.length, 2)
  assert.equal(h.sent[0]!.uploadKey, h.sent[1]!.uploadKey, 'the retry names the same upload')
  assert.equal(server.stored(), 1, 'the server answered the repeat with its first reply, and stored nothing')
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
})

test('restart: a scan captured offline is sent by a new page, over the same store', async () => {
  const memory = memoryStore()
  const before = harness({ online: false, store: memory })
  await before.outbox.capture(scan('a'))
  const after = harness({ online: true, store: memory })
  await after.outbox.start()
  assert.equal(after.sent.length, 1)
  const [record] = await after.outbox.list()
  assert.equal(record!.state, 'synced')
  assert.equal(memory.bodies.size, 0)
})

test('restart: a page that stopped mid-send leaves its scan due again, and the next page sends it with the same key', async () => {
  const memory = memoryStore()
  const first = harness({ online: true, store: memory })
  first.answerWith(() => new Promise<Response>(() => {})) // never answers: the page is closed here
  void first.outbox.capture(scan('a'))
  await settle()
  assert.equal((await memory.store.list())[0]!.state, 'uploading')
  const key = first.sent[0]!.uploadKey
  const second = harness({ online: true, store: memory })
  await second.outbox.start()
  assert.equal(second.sent.length, 1)
  assert.equal(second.sent[0]!.uploadKey, key)
  assert.equal((await second.outbox.list())[0]!.state, 'synced')
})

test('a scan is sent with the photos of its objects by the run of the app that took them alone, and without them once the app is opened again', async () => {
  for (const [kept, now, photos] of [['run-1', 'run-1', 1], ['run-1', 'run-2', 0], [undefined, 'run-2', 0]] as const) {
    const memory = memoryStore()
    const first = harness({ online: false, store: memory, ...(kept ? { run: kept } : {}) })
    await first.outbox.capture(scan('a'))
    const captured = [...memory.bodies.values()][0]!
    assert.equal(captured.crops.length, 1, 'the run that took them can still send them')
    const next = harness({ online: true, store: memory, run: now })
    await next.outbox.start()
    const why = `kept by ${kept ?? 'an older build'}, sent by ${now}`
    assert.deepEqual(next.sent.map(({ body }) => body), [{ ...captured, crops: captured.crops.slice(0, photos) }], why)
    assert.equal((await next.outbox.list())[0]!.state, 'synced', why)
  }
})

test('one send at a time: two passes at once send each scan once, never together', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('a'))
  await h.outbox.capture(scan('b'))
  h.setOnline(true)
  let inFlight = 0
  let peak = 0
  h.answerWith(async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await settle()
    inFlight -= 1
    return json(200, { filename: `server-${h.sent.length}.glb` })
  })
  await Promise.all([h.outbox.flush('online'), h.outbox.flush('timer'), h.outbox.flush('online')])
  assert.equal(h.sent.length, 2)
  assert.equal(peak, 1)
  assert.equal(new Set(h.sent.map((s) => s.uploadKey)).size, 2)
})

test('remove: a queued scan is forgotten with its bytes, and one being sent is kept', async () => {
  const h = harness({ online: false })
  const queued = await h.outbox.capture(scan('a'))
  assert.equal(queued.outcome, 'queued')
  const id = queued.outcome === 'queued' ? queued.localId : ''
  assert.equal(await h.outbox.remove(id), 'removed')
  assert.equal(h.memory.rows.size, 0)
  assert.equal(h.memory.bodies.size, 0)
  assert.equal(await h.outbox.remove(id), 'missing')

  const busy = harness({ online: true })
  busy.answerWith(() => new Promise<Response>(() => {}))
  void busy.outbox.capture(scan('b'))
  await settle()
  const [inFlight] = await busy.outbox.list()
  assert.equal(await busy.outbox.remove(inFlight!.localId), 'busy')
})

test('retry refuses a scan that is on the server, and one that is being sent', async () => {
  const h = harness({ online: true })
  await h.outbox.capture(scan('a'))
  const [synced] = await h.outbox.list()
  assert.equal(await h.outbox.retry(synced!.localId), false)
  assert.equal(await h.outbox.retry('scan-unknown'), false)
})

test('the list is newest first, and only the last SYNCED_KEPT synced scans stay, with no bytes', async () => {
  const h = harness({ online: true })
  for (let n = 0; n < SYNCED_KEPT + 3; n++) {
    h.advance(1000)
    await h.outbox.capture(scan(`s${n}`, { scanKey: `entry-${n}` }))
  }
  await settle()
  const listed = await h.outbox.list()
  assert.equal(listed.length, SYNCED_KEPT)
  assert.ok(listed[0]!.createdAt > listed[1]!.createdAt, 'newest first')
  assert.equal(h.memory.bodies.size, 0)
})

test('the save that ends a walk marks its row with the walk and the mark outlives the send and a reload', async () => {
  const page = harness({ online: false })
  await page.outbox.capture(scan('a', { walk: { sessionId: 'sess-abc', arRunId: 'run-1' } }))
  await page.outbox.capture(scan('b', { autoSaved: true }))
  page.setOnline(true)
  await page.outbox.flush('online')
  await settle()
  const reloaded = harness({ store: page.memory })
  const rows = await reloaded.outbox.list()
  assert.deepEqual(rows.map((one) => [one.filename, one.state, one.walk]), [
    ['room-scan-a.glb', 'synced', { sessionId: 'sess-abc', arRunId: 'run-1' }],
    ['room-scan-b.glb', 'synced', undefined],
  ])
})

test('a newer autosave of a scan replaces an older one that is not yet sent; a manual export and another scan are kept', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('manual', { autoSaved: false }))
  await h.outbox.capture(scan('auto-1', { autoSaved: true }))
  h.advance(1000)
  await h.outbox.capture(scan('auto-2', { autoSaved: true }))
  await h.outbox.capture(scan('other', { autoSaved: true, scanKey: 'entry-2' }))
  const kept = (await h.outbox.list()).map((r) => r.filename).sort()
  assert.deepEqual(kept, ['room-scan-auto-2.glb', 'room-scan-manual.glb', 'room-scan-other.glb'])
})

test('a newer autosave replaces an older one the server refused, so a walk it keeps refusing keeps one copy', async () => {
  const h = harness({ online: true })
  h.answerWith(async () => json(400, { error: 'bad sidecar' }))
  await h.outbox.capture(scan('auto-1', { autoSaved: true }))
  h.advance(1000)
  await h.outbox.capture(scan('auto-2', { autoSaved: true }))
  const listed = await h.outbox.list()
  assert.deepEqual(listed.map((r) => [r.filename, r.state]), [['room-scan-auto-2.glb', 'failed']])
  assert.equal(h.memory.bodies.size, 1)
})

test('a newer autosave does not replace an older one the server already holds', async () => {
  const h = harness({ online: true })
  await h.outbox.capture(scan('auto-1', { autoSaved: true }))
  h.answerWith(async () => json(400, { error: 'bad sidecar' }))
  h.advance(1000)
  await h.outbox.capture(scan('auto-2', { autoSaved: true }))
  assert.deepEqual((await h.outbox.list()).map((r) => r.state).sort(), ['failed', 'synced'])
})

test('a store that refuses the scan does not lose it: it is sent now, and the page is told it was not kept', async () => {
  const h = harness({ online: true })
  h.memory.store.add = async () => {
    throw new Error('QuotaExceededError')
  }
  const result = await h.outbox.capture(scan('a'))
  assert.deepEqual(result, { outcome: 'uploaded', filename: 'server-1.glb' })
  assert.equal(h.sent.length, 1)
  assert.equal(h.notices[0]?.type, 'offline-queue-failed')
})

test('a store that refuses the scan while the phone is offline says the scan was not kept, and nothing is sent', async () => {
  const h = harness({ online: false })
  h.memory.store.add = async () => {
    throw new Error('QuotaExceededError')
  }
  const result = await h.outbox.capture(scan('a'))
  assert.equal(result.outcome, 'failed')
  assert.equal(result.outcome === 'failed' ? result.localId : 'x', null)
  assert.equal(h.sent.length, 0)
})

test('a row never holds a credential: nothing stored names an authorization header or a token', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('a'))
  const stored = JSON.stringify([...h.memory.rows.values()])
  assert.doesNotMatch(stored, /authorization|bearer/i)
})

test('the page is told of each change through subscribe, and a listener that left is not told', async () => {
  const h = harness({ online: false })
  let told = 0
  const stop = h.outbox.subscribe(() => {
    told += 1
  })
  await h.outbox.capture(scan('a'))
  const before = told
  assert.ok(before >= 1)
  stop()
  h.setOnline(true)
  await h.outbox.flush('online')
  assert.equal(told, before)
})

test('the state text says in plain words what each state means', () => {
  const text = (state: ScanOutboxRecord['state'], reason: string | null = null) => scanOutboxStateText(row({ state, reason }))
  assert.equal(text('local'), 'Saved on this phone. It is sent when the phone is online.')
  assert.equal(text('queued', 'waiting for a connection'), 'Saved on this phone. It is sent when the phone is online.')
  assert.equal(text('queued', 'the server did not take it (503)'), 'Saved on this phone. It is sent again: the server did not take it (503).')
  assert.equal(text('uploading'), 'Sending to the server.')
  assert.equal(text('synced'), 'On the server.')
  assert.equal(text('failed', 'the server refused it (400)'), 'Not sent: the server refused it (400). It is kept on this phone.')
})

test('a capture\'s bytes are reported for its own try only: a later try from flush sends as it always did (wave 29, 0009)', async () => {
  const h = harness()
  h.answerWith(async () => json(500, { error: 'disk full' }))
  const bytes: Array<[number, number]> = []
  const result = await h.outbox.capture({ ...scan('a'), onProgress: (sent, total) => bytes.push([sent, total]) })
  assert.equal(result.outcome, 'queued')
  assert.equal(h.sent.length, 1)
  assert.equal(h.sent[0]!.progress, true, 'the capture\'s own try is asked for its bytes')
  assert.equal(bytes.length, 1)
  h.answerWith(async () => json(200, { filename: 'server-1.glb', size: 16, job: 'job-1' }))
  h.advance(60 * 60_000)
  await h.outbox.flush('timer')
  await settle()
  assert.equal(h.sent.length, 2)
  assert.equal(h.sent[1]!.progress, false, 'a later try reports nothing')
  assert.equal(bytes.length, 1)
})

test('Finish never gets the safe-to-leave progress signal for an upload with no copy on the phone', async () => {
  for (const method of ['list', 'add'] as const) {
    const h = harness()
    h.memory.store[method] = async () => { throw new Error('QuotaExceededError') }
    let progress = 0
    const result = await h.outbox.capture(scan('a', { onProgress: () => { progress += 1 } }))
    assert.deepEqual(result, { outcome: 'uploaded', filename: 'server-1.glb' })
    assert.equal(progress, 0, method)
    assert.equal(h.memory.bodies.size, 0)
  }
})

test('Discard removes only this walk’s unsent autosaves before reload, including their bodies', async () => {
  const h = harness()
  await h.outbox.capture(scan('sent', { autoSaved: true }))
  h.setOnline(false)
  await h.outbox.capture(scan('local', { autoSaved: true }))
  await h.outbox.capture(scan('manual'))
  await h.outbox.capture(scan('other', { autoSaved: true, scanKey: 'entry-2' }))
  await h.outbox.discardAutosaves('entry-1')
  assert.equal(h.memory.bodies.size, 2)
  assert.deepEqual((await h.outbox.list()).map((r) => r.filename).sort(), ['room-scan-manual.glb', 'room-scan-other.glb', 'room-scan-sent.glb'])
  const reload = harness({ store: h.memory })
  await reload.outbox.start()
  assert.deepEqual(reload.sent.map((s) => s.filename).sort(), ['room-scan-manual.glb', 'room-scan-other.glb'])
})

test('Discard drains a write in progress and blocks a late export and a reconnect from sending it', async () => {
  const h = harness()
  const { add } = h.memory.store
  let resume = (): void => {}
  const wait = new Promise<void>((resolve) => { resume = resolve })
  h.memory.store.add = async (...args) => {
    await wait
    await add(...args)
  }
  const saving = h.outbox.capture(scan('writing', { autoSaved: true }))
  await settle()
  const discard = h.outbox.discardAutosaves('entry-1')
  const reconnect = h.outbox.flush('online')
  resume()
  await Promise.all([discard, reconnect, saving])
  await h.outbox.capture(scan('late', { autoSaved: true }))
  assert.equal(h.sent.length, 0)
  assert.equal(h.memory.rows.size, 0)
  assert.equal(h.memory.bodies.size, 0)
  assert.deepEqual(await h.outbox.list(), [])
})

test('Discard does not wait for an upload and a late reply cannot queue a retry', async () => {
  const h = harness()
  let reply = (): void => {}
  h.answerWith(() => new Promise<Response>((resolve) => { reply = () => resolve(json(500, {})) }))
  const sending = h.outbox.capture(scan('uploading', { autoSaved: true }))
  await settle()
  assert.equal(h.sent.length, 1)
  await h.outbox.discardAutosaves('entry-1')
  reply()
  await sending
  await h.outbox.flush('online')
  assert.equal(h.sent.length, 1)
  assert.equal(h.memory.rows.size, 0)
  assert.equal(h.memory.bodies.size, 0)
})

test('Discard reports a failed deletion and keeps the walk from uploading while the user retries', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('local', { autoSaved: true }))
  const { remove } = h.memory.store
  h.memory.store.remove = async () => { throw new Error('delete failed') }
  await assert.rejects(h.outbox.discardAutosaves('entry-1'), /delete failed/)
  h.setOnline(true)
  await h.outbox.flush('online')
  assert.equal(h.sent.length, 0)
  h.memory.store.remove = remove
  await h.outbox.discardAutosaves('entry-1')
  assert.equal(h.memory.rows.size, 0)
  assert.equal(h.memory.bodies.size, 0)
})

test('Deleting walks with their scans takes each scan of them the phone holds unsent, and no other', async () => {
  const h = harness()
  const gone = { sessionId: 'sess-gone' }
  await h.outbox.capture(scan('sent', gone))
  h.answerWith(async () => json(400, { error: 'no' }))
  await h.outbox.capture(scan('refused', gone))
  h.setOnline(false)
  await h.outbox.capture(scan('waiting', gone))
  await h.outbox.capture(scan('autosaved', { ...gone, autoSaved: true }))
  await h.outbox.capture(scan('kept', { sessionId: 'sess-kept' }))
  await h.outbox.capture(scan('unnamed', { sessionId: null }))
  const dropped = await h.outbox.discardSessions(['sess-gone', 'sess-never-saved'])
  assert.deepEqual(dropped.map((r) => r.filename).sort(), ['room-scan-autosaved.glb', 'room-scan-refused.glb', 'room-scan-waiting.glb'])
  assert.deepEqual((await h.outbox.list()).map((r) => r.filename).sort(), ['room-scan-kept.glb', 'room-scan-sent.glb', 'room-scan-unnamed.glb'])
  assert.equal(h.memory.bodies.size, 2, 'and their bytes are gone from the phone')
  const reload = harness({ store: h.memory })
  await reload.outbox.start()
  assert.deepEqual(reload.sent.map((s) => s.filename).sort(), ['room-scan-kept.glb', 'room-scan-unnamed.glb'])
})

test('Deleting walks with their scans stops the upload of one, and a scan of them still being saved is not kept', async () => {
  const h = harness()
  let stopped = false
  h.env.send = (_body, _filename, _uploadKey, _onProgress, _target, stop) => new Promise((_, reject) => {
    stop.addEventListener('abort', () => {
      stopped = true
      reject(stop.reason)
    })
  })
  const sending = h.outbox.capture(scan('uploading', { sessionId: 'sess-gone' }))
  await settle()
  assert.equal((await h.outbox.list())[0]?.state, 'uploading')
  const { add } = h.memory.store
  let resume = (): void => {}
  const wait = new Promise<void>((resolve) => { resume = resolve })
  h.memory.store.add = async (...args) => {
    await wait
    await add(...args)
  }
  const saving = h.outbox.capture(scan('writing', { sessionId: 'sess-gone' }))
  await settle()
  const discard = h.outbox.discardSessions(['sess-gone'])
  await settle()
  resume()
  await Promise.all([discard, sending, saving])
  assert.equal(stopped, true)
  await h.outbox.capture(scan('late', { sessionId: 'sess-gone' }))
  await h.outbox.flush('online')
  assert.deepEqual([h.memory.rows.size, h.memory.bodies.size, await h.outbox.list()], [0, 0, []])
})

test('Deleting walks with their scans leaves a walk whose scan another account saved on this phone', async () => {
  const h = harness({ online: false })
  const other = { server: original.server, subject: 'other' }
  await h.outbox.capture(scan('theirs', { sessionId: 'sess-theirs', destination: other }))
  await h.outbox.capture(scan('mine', { sessionId: 'sess-mine' }))
  h.env.destinationCurrent = (target) => sameDestination(target, original)
  assert.deepEqual((await h.outbox.discardSessions(['sess-theirs', 'sess-mine'])).map((r) => r.filename), ['room-scan-mine.glb'])
  assert.deepEqual((await h.outbox.list()).map((r) => r.filename), ['room-scan-theirs.glb'])
  h.env.destinationCurrent = (target) => sameDestination(target, other)
  h.setOnline(true)
  await h.outbox.flush('online')
  assert.deepEqual(h.sent.map((s) => s.filename), ['room-scan-theirs.glb'], 'and it is still sent once that account is back')
})

test('a scan the server refuses because its walk was deleted with its scans leaves the phone, and one a proxy refuses stays', async () => {
  const withdrawn = { error: 'This scan was not saved, because its walk was deleted together with its scans.', withdrawn: true }
  const h = harness({ online: false })
  await h.outbox.capture(scan('waited'))
  h.env.send = async () => json(410, withdrawn)
  const told: string[] = []
  h.env.withdrawn = (record) => { told.push(record.filename) }
  h.setOnline(true)
  await h.outbox.flush('online')
  assert.deepEqual([h.memory.rows.size, h.memory.bodies.size, await h.outbox.list()], [0, 0, []])
  assert.deepEqual(told, ['room-scan-waited.glb'], 'so that the phone\'s record of the walk goes too (src/capture/walk-records.ts)')
  assert.deepEqual(h.notices.filter((notice) => notice.type === 'offline-rejected'), [], 'the person asked for it, so nobody is told to send it again')
  const saved = await h.outbox.capture(scan('now'))
  assert.deepEqual([saved.outcome, h.memory.rows.size], ['failed', 0], 'a save that waits for its answer is not called kept')

  h.env.send = async () => new Response('Gone', { status: 410 })
  await h.outbox.capture(scan('proxy'))
  assert.deepEqual((await h.outbox.list()).map((r) => [r.filename, r.state]), [['room-scan-proxy.glb', 'failed']])
})

test('Deleting walks with their scans asks who is signed in once the app has a new token', async () => {
  let token = 1
  const guard = destinationGuard({
    origin: () => original.server,
    ready: async () => {},
    session: () => {
      const mine = token
      return { signed: true, current: () => mine === token }
    },
    read: async () => Response.json({ sub: original.subject }),
  })
  const h = harness()
  Object.assign(h.env, { verifyDestination: guard.verify, pendingDestination: guard.pending, destinationCurrent: guard.current })
  h.env.send = async () => json(400, { error: 'x' })
  await h.outbox.capture(scan('refused'))
  assert.deepEqual((await h.outbox.list()).map((r) => r.state), ['failed'], 'never sent again by itself')
  token = 2
  assert.deepEqual((await h.outbox.discardSessions(['sess-abc'])).map((r) => r.filename), ['room-scan-refused.glb'])
  assert.equal(h.memory.bodies.size, 0)
})

// ── A scan that brings its room (wave 29, 0009) ───────────────────────────────────────────────────

const STUDY: NewRoom = { projectId: 'home', area: { areaId: 'area-study', name: 'Study', kind: 'room', parentAreaId: null } }

/** A walk saved into a room its place doesn't have: its sidecar names the room's id and it brings the room. */
const roomScan = (overrides: Partial<CapturedScan> = {}): CapturedScan => ({
  ...scan('a'),
  newRoom: STUDY,
  body: { ...body(16, 'a'), metadata: JSON.stringify({ scanName: 'room-scan-a', projectId: 'home', areaId: 'area-study' }) },
  ...overrides,
})

const sentRoom = (sent: Sent): unknown => (JSON.parse(sent.body.metadata) as { areaId: unknown }).areaId

test('a scan is on the phone before its place is asked for the room and is sent once the place has it', async () => {
  const h = harness()
  let keptWhenAsked = -1
  h.placeAnswers(async (room) => {
    keptWhenAsked = h.memory.bodies.size
    assert.equal(h.sent.length, 0, 'the room comes first')
    return { kind: 'room', areaId: room.area.areaId }
  })
  const scanned = roomScan()
  assert.deepEqual(await h.outbox.capture(scanned), { outcome: 'uploaded', filename: 'server-1.glb' })
  assert.equal(keptWhenAsked, 1)
  assert.deepEqual(h.asked, [STUDY])
  assert.equal(h.sent[0]!.body.metadata, scanned.body.metadata, 'the bytes are the ones captured')
})

test('saved offline, the room waits with its scan, through a restart and both go when the phone is back', async () => {
  const first = harness({ online: false })
  assert.equal((await first.outbox.capture(roomScan())).outcome, 'queued')
  assert.equal(first.asked.length, 0)
  const second = harness({ store: first.memory })
  assert.deepEqual(waitingRoomsOf(await second.outbox.list()), [STUDY], 'Home can draw it and the list can name it')
  await second.outbox.start()
  await settle()
  assert.deepEqual(second.asked, [STUDY])
  assert.equal(sentRoom(second.sent[0]!), 'area-study')
  const rows = await second.outbox.list()
  assert.equal(rows[0]!.state, 'synced')
  assert.deepEqual(waitingRoomsOf(rows), [], 'the place has the room now')
})

test('a place that does not answer keeps the scan and its room, however many tries it takes and nothing is sent', async () => {
  const h = harness()
  h.placeAnswers(async () => ({ kind: 'not-now', status: 0 }))
  assert.equal((await h.outbox.capture(roomScan())).outcome, 'queued')
  for (let i = 0; i < 6; i += 1) {
    h.advance(60 * 60_000)
    await h.outbox.flush('timer')
  }
  const [row] = await h.outbox.list()
  assert.equal(h.asked.length, 7)
  assert.equal(h.sent.length, 0)
  assert.equal(row!.reason, 'could not reach the server')
  assert.equal(rowRoom(row!), 'area-study')
  h.placeAnswers(async () => { throw new TypeError('Failed to fetch') })
  await h.outbox.flush('online')
  assert.equal((await h.outbox.list())[0]!.state, 'queued', 'a request that throws is no answer')
})

test('with the server away a new room waits with its scan, uncounted and both go on the first pass after it is back', async () => {
  const h = harness()
  h.setServerThere(false)
  h.placeAnswers(async () => ({ kind: 'not-now', status: 0 }))
  assert.equal((await h.outbox.capture(roomScan())).outcome, 'queued')
  await h.outbox.flush('timer')
  let [row] = await h.outbox.list()
  assert.equal(h.asked.length, 0, 'the place is not asked for the room while the server is away')
  assert.equal(row!.attempts, 0)
  assert.equal(rowRoom(row!), 'area-study')
  h.setServerThere(true)
  h.placeAnswers(async (room) => ({ kind: 'room', areaId: room.area.areaId }))
  await h.outbox.flush('timer')
  ;[row] = await h.outbox.list()
  assert.equal(row!.state, 'synced')
  assert.equal(h.asked.length, 1)
  assert.equal((JSON.parse(h.sent[0]!.body.metadata) as { areaId?: string }).areaId, 'area-study')
})

test('a place that takes longer than 10 s to answer is not waited for', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = harness()
  h.placeAnswers(() => new Promise(() => {}))
  let result: Awaited<ReturnType<typeof h.outbox.capture>> | null = null
  const saving = h.outbox.capture(roomScan()).then((value) => { result = value })
  for (let i = 0; i < 50; i += 1) await Promise.resolve()
  assert.equal(h.memory.bodies.size, 1, 'the scan is on the phone all the while')
  assert.equal(h.asked.length, 1)
  t.mock.timers.tick(9_999)
  for (let i = 0; i < 50; i += 1) await Promise.resolve()
  assert.equal(result, null)
  t.mock.timers.tick(1)
  await saving
  assert.deepEqual(result, { outcome: 'queued', localId: `scan-${T0}-1` })
  assert.equal(h.sent.length, 0)
})

test('a place that wants a sign-in holds the scan for it, uncounted, with its room', async () => {
  const h = harness()
  h.placeAnswers(async () => ({ kind: 'not-now', status: 401 }))
  const result = await h.outbox.capture(roomScan())
  assert.equal(result.outcome === 'queued' && result.heldForSignIn, true)
  assert.equal((await h.outbox.list())[0]!.attempts, 0)
  h.placeAnswers(async (room) => ({ kind: 'room', areaId: room.area.areaId }))
  await h.outbox.flush('retry')
  assert.equal(sentRoom(h.sent[0]!), 'area-study')
})

test('the place\'s own room of that name takes the scan and every try of it sends the same bytes', async () => {
  const h = harness()
  h.placeAnswers(async () => ({ kind: 'room', areaId: 'area-theirs' }))
  h.answerWith(async () => json(503, {}))
  await h.outbox.capture(roomScan())
  assert.equal(rowRoom((await h.outbox.list())[0]!), 'area-theirs')
  assert.deepEqual(waitingRoomsOf(await h.outbox.list()), [], 'no second Study is drawn')
  h.answerWith(async () => json(200, { filename: 'server-1.glb' }))
  h.advance(60 * 60_000)
  await h.outbox.flush('timer')
  assert.equal(h.asked.length, 1, 'the place is asked once')
  assert.deepEqual(h.sent.map(sentRoom), ['area-theirs', 'area-theirs'])
  assert.equal(h.sent[0]!.body.metadata, h.sent[1]!.body.metadata, 'so the server knows the second for a repeat')
})

test('a place that is gone, or takes no rooms from this account, still gets the scan, with no room', async () => {
  const h = harness()
  h.placeAnswers(async () => ({ kind: 'none' }))
  assert.equal((await h.outbox.capture(roomScan())).outcome, 'uploaded')
  assert.equal(sentRoom(h.sent[0]!), null)
  assert.equal(rowRoom((await h.outbox.list())[0]!), null)
})

test('a server that can read the place and not write it gets the scan with no room on the third try', async () => {
  const h = harness()
  h.placeAnswers(async () => ({ kind: 'not-written', status: 500 }))
  assert.equal((await h.outbox.capture(roomScan())).outcome, 'queued')
  assert.equal((await h.outbox.list())[0]!.reason, 'the server could not add its room (500)')
  for (let i = 1; i < MAX_ROOM_TRIES; i += 1) {
    assert.equal(h.sent.length, 0)
    h.advance(60 * 60_000)
    await h.outbox.flush('timer')
  }
  assert.equal(h.asked.length, MAX_ROOM_TRIES)
  assert.equal(sentRoom(h.sent[0]!), null)
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
})

test('with no copy on the phone, the room is asked for and the one upload follows, or the save fails and the walk stays open', async () => {
  const full = () => {
    const h = harness()
    h.memory.store.add = async () => { throw new Error('QuotaExceededError') }
    return h
  }
  const taken = full()
  assert.equal((await taken.outbox.capture(roomScan())).outcome, 'uploaded')
  assert.deepEqual([taken.asked.length, sentRoom(taken.sent[0]!)], [1, 'area-study'])
  const silent = full()
  silent.placeAnswers(async () => ({ kind: 'not-now', status: 0 }))
  assert.deepEqual(await silent.outbox.capture(roomScan()), { outcome: 'failed', reason: 'could not reach the server', localId: null })
  assert.equal(silent.sent.length, 0)
  const broken = full()
  broken.placeAnswers(async () => ({ kind: 'not-written', status: 500 }))
  assert.equal((await broken.outbox.capture(roomScan())).outcome, 'uploaded', 'the only copy is never held back for a room')
  assert.equal(sentRoom(broken.sent[0]!), null)
})

test('a kept scan names its Place, so it counts for that Place while it waits even with no scan entry on the phone', async () => {
  // A Places store that couldn't be opened keeps no scan entry. Home and Delete place then read the Place from the row.
  const h = harness({ online: false })
  assert.equal((await h.outbox.capture(scan('a', { projectId: 'garage', scanKey: 'entry-never-kept' }))).outcome, 'queued')
  const [kept] = await h.outbox.list()
  assert.equal(kept!.projectId, 'garage')
  assert.equal(rowPlace(kept!, null), 'garage')
  // A scan entry the phone kept still says where the scan is.
  assert.equal(rowPlace(kept!, { projectId: 'kitchen-place' }), 'kitchen-place')
  assert.equal(rowPlace(kept!, { projectId: null }), null)
  // A row an older build wrote names its Place only when it brings a room.
  assert.equal(rowPlace(row({ newRoom: STUDY }), null), 'home')
  assert.equal(rowPlace(row(), null), null)
  const none = harness({ online: false })
  await none.outbox.capture(scan('b'))
  assert.equal('projectId' in (await none.outbox.list())[0]!, false, 'a scan saved into no Place names none')
  assert.equal('areaId' in (await none.outbox.list())[0]!, false, 'a scan saved into no room names none')
})

test('a kept scan walked into a room its place has names that room, so Home shows it waiting there with no scan entry', async () => {
  const h = harness({ online: false })
  await h.outbox.capture(scan('a', { projectId: 'garage', areaId: 'area-bench', scanKey: 'entry-never-kept' }))
  const [kept] = await h.outbox.list()
  assert.equal(kept!.areaId, 'area-bench')
  assert.equal(rowArea(kept!, null), 'area-bench')
  // A scan entry the phone kept still says which room the scan is in.
  assert.equal(rowArea(kept!, { areaId: 'area-loft' }), 'area-loft')
  assert.equal(rowArea(kept!, { areaId: null }), null)
  // The room a scan brings, or the one its place answered with, comes first.
  assert.equal(rowArea(row({ newRoom: STUDY, areaId: 'area-bench' }), { areaId: 'area-loft' }), 'area-study')
  assert.equal(rowArea(row({ newRoom: STUDY, filedIn: null }), null), null)
  // A row an older build wrote names no room of its own.
  assert.equal(rowArea(row(), null), null)
})

test('the export names the scan entry\'s Place and room on the row and Home counts a waiting scan by rowPlace and rowArea', () => {
  assert.match(readFileSync(join(ROOT, 'src/export/gltf.ts'), 'utf8'), /\.\.\.\(scanEntry\?\.projectId \? \{ projectId: scanEntry\.projectId \} : \{\}\),\n\s*\.\.\.\(scanEntry\?\.areaId \? \{ areaId: scanEntry\.areaId \} : \{\}\),\n\s*body: \{/)
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  const unsent = main.slice(main.indexOf('\nasync function unsentScans('), main.indexOf('\n}\n', main.indexOf('\nasync function unsentScans(')))
  assert.match(unsent, /return \{ projectId: rowPlace\(row, entry\), areaId: rowArea\(row, entry\),/)
})

test('a row is filed once, while it is being sent and only when it brings a room', () => {
  const sending = row({ state: 'uploading', newRoom: STUDY })
  const filed = nextRecord(sending, { type: 'filed', areaId: 'area-study', at: T0 + 1 })
  assert.equal(filed.filedIn, 'area-study')
  assert.throws(() => nextRecord(filed, { type: 'filed', areaId: null, at: T0 + 2 }), /filed is not a change/)
  assert.throws(() => nextRecord(row({ state: 'queued', newRoom: STUDY }), { type: 'filed', areaId: null, at: T0 }), /filed is not a change/)
  assert.throws(() => nextRecord(row({ state: 'uploading' }), { type: 'filed', areaId: null, at: T0 }), /filed is not a change/)
  assert.equal(rowRoom(row()), undefined, 'a scan that brings none is where its entry says')
})

test('sync receipt follows the uploaded file through online and delayed sends, including rejection and old servers', async () => {
  for (const status of ['saved', 'rejected', undefined, 'unexpected'] as const) {
    for (const online of [true, false]) {
      const h = harness({ online })
      h.answerWith(async () => json(200, { filename: 'walk.glb', syncPointStatus: status }))
      const result = await h.outbox.capture(scan('a', { syncPointRequested: true }))
      const expected = status === 'saved' || status === 'rejected' ? status : undefined
      if (online) {
        assert.equal(result.outcome, 'uploaded')
        if (result.outcome === 'uploaded') assert.equal(result.syncPointStatus, expected)
      } else {
        assert.equal(result.outcome, 'queued')
        h.setOnline(true)
        await h.outbox.flush('online')
        assert.equal(h.synced[0]?.syncPointRequested, true)
        assert.equal(h.synced[0]?.syncPointStatus, expected)
      }
      const [record] = await h.outbox.list()
      assert.equal(record?.state, 'synced')
      assert.equal(record?.syncPointStatus, expected)
    }
  }
})


test('a signed-out, switched-account or switched-server retry holds the whole walk for its original identity', async () => {
  const first = harness({ online: false })
  await first.outbox.capture(roomScan())
  for (const current of [null, { ...original, subject: 'other' }, { ...original, server: 'https://office.example' }]) {
    const again = harness({ store: first.memory })
    again.env.verifyDestination = async d => d.server === current?.server && d.subject === current.subject
    await again.outbox.start()
    const [held] = await again.outbox.list()
    assert.deepEqual(held!.destination, original)
    assert.equal(held!.attempts, 0)
    assert.equal(scanOutboxStateText(held!), DESTINATION_WAIT)
    await again.outbox.retry(held!.localId)
    await again.outbox.flush('retry')
    assert.equal(again.sent.length + again.asked.length, 0)
    assert.equal(first.memory.bodies.size, 1)
    await settle()
  }
  const originalUser = harness({ store: first.memory })
  await originalUser.outbox.flush('online')
  assert.equal(originalUser.asked.length, 1)
  assert.equal(originalUser.sent.length, 1)
})

test('legacy and unknown identities are never inferred from the current login, even after Retry', async () => {
  const h = harness()
  await h.memory.store.add(row({ destination: undefined, state: 'uploading' }), body())
  await h.outbox.start()
  await h.outbox.capture(roomScan({ destination: null }))
  for (const item of await h.outbox.list()) {
    assert.equal(scanOutboxStateText(item), UNBOUND_WAIT)
    await h.outbox.retry(item.localId)
  }
  await h.outbox.flush('retry')
  assert.equal(h.sent.length + h.asked.length, 0)
  assert.equal(h.memory.bodies.size, 2)
})

test('a switch while adding a room stops the upload even on the storage-full path', async () => {
  for (const full of [false, true]) {
    const h = harness()
    if (full) h.memory.store.add = async () => { throw new Error('storage full') }
    let active = true
    h.env.destinationCurrent = () => active
    h.placeAnswers(async () => { active = false; return { kind: 'room', areaId: 'office' } })
    const result = await h.outbox.capture(roomScan())
    assert.equal(h.sent.length, 0)
    assert.equal(result.outcome, full ? 'failed' : 'queued')
    if (!full) assert.equal((await h.outbox.list())[0]!.reason, DESTINATION_WAIT)
  }
})

test('the destination is copied before storage yields and a different owner cannot supersede an autosave', async () => {
  const h = harness({ online: false })
  const chosen = { ...original }
  const saving = h.outbox.capture(scan('a', { autoSaved: true, destination: chosen }))
  chosen.subject = 'changed'
  await saving
  await h.outbox.capture(scan('b', { autoSaved: true, destination: chosen }))
  assert.deepEqual((await h.outbox.list()).map(r => r.destination), [original, chosen])
})

test('a browser account change while checking health blocks the model before dispatch', async () => {
  const h = harness()
  let originalCookie = true
  h.env.verifyDestination = async () => originalCookie
  h.env.serverAnswers = async () => { originalCookie = false; return true }
  await h.outbox.capture(scan())
  assert.equal(h.sent.length, 0)
  assert.equal((await h.outbox.list())[0]!.reason, DESTINATION_WAIT)
})

test('a scan saved or retried while its server does not answer waits for the server, not for another server or account', async () => {
  for (const kind of ['scan', 'room'] as const) {
    const h = harness({ online: true })
    // The page's check asks the server who this is, so with the server away it gets no answer and fails.
    let there = false
    h.setServerThere(false)
    h.env.verifyDestination = async () => there
    const result = await h.outbox.capture(kind === 'room' ? roomScan() : scan())
    assert.deepEqual(result, { outcome: 'queued', localId: (await h.outbox.list())[0]!.localId }, 'not held for a sign-in or an account')
    const [saved] = await h.outbox.list()
    assert.equal(saved!.reason, 'waiting for a connection')
    assert.equal(scanOutboxStateText(saved!), 'Saved on this phone. It is sent when the phone is online.')
    await h.outbox.retry(saved!.localId)
    await settle()
    assert.equal((await h.outbox.list())[0]!.reason, 'waiting for a connection', 'Try again with the server still away')
    assert.equal(h.sent.length + h.asked.length, 0)
    there = true
    h.setServerThere(true)
    await h.outbox.flush('timer')
    assert.equal(h.sent.length, 1)
    assert.equal((await h.outbox.list())[0]!.state, 'synced')
  }
})

test('a scan the server answers for with another account, or one for another server, is still held for its own', async () => {
  const answered = harness({ online: true })
  answered.env.verifyDestination = async () => false
  await answered.outbox.capture(scan())
  assert.equal((await answered.outbox.list())[0]!.reason, DESTINATION_WAIT)
  const moved = harness({ online: true })
  moved.env.verifyDestination = async () => false
  moved.env.server = () => 'https://office.example'
  moved.setServerThere(false)
  await moved.outbox.capture(scan())
  assert.equal((await moved.outbox.list())[0]!.reason, DESTINATION_WAIT, 'whatever the server the app uses now answers')
  assert.equal(answered.sent.length + moved.sent.length, 0)
})

test('Hub-only autosaves keep a refused GLB separate from a second login and from old unscoped jobs', async () => {
  const h = harness({ online: false })
  const guest = { server: original.server, subject: null }
  const first = { ...guest, hubScope: 'login-a' }
  const second = { ...guest, hubScope: 'login-b' }
  await h.outbox.capture(scan('legacy', { autoSaved: true, destination: guest }))
  h.setOnline(true)
  h.answerWith(async () => json(403, {}))
  await h.outbox.capture(scan('first', { autoSaved: true, destination: first }))
  assert.equal(h.sent.length, 1)
  h.setOnline(false)
  await h.outbox.capture(scan('second', { autoSaved: true, destination: second }))
  assert.equal(h.memory.bodies.size, 3)
  h.env.verifyDestination = async d => sameDestination(d, second)
  h.env.destinationCurrent = d => sameDestination(d, second)
  h.answerWith(async () => json(200, { filename: 'second.glb' }))
  h.setOnline(true)
  await h.outbox.flush('retry')
  assert.deepEqual(h.sent.map(s => s.filename), ['room-scan-first.glb', 'room-scan-second.glb'])
  assert.equal(h.memory.bodies.size, 2)
})

test('a concurrent identity read during health or room creation cannot lose or transfer a manual export', async () => {
  for (const phase of ['health', 'room', 'room-storage-full']) {
    for (const answer of ['original', 'other', 'refused']) {
      const h = harness()
      let concurrent = false
      let parsed!: () => void
      const parsing = new Promise<void>(resolve => { parsed = resolve })
      const guard = destinationGuard({
        origin: () => original.server, ready: async () => {}, session: () => ({ signed: false, current: () => true }),
        async read() {
          if (!concurrent) return Response.json({ sub: original.subject })
          const response = Response.json({ sub: answer })
          response.json = async () => {
            parsed()
            await new Promise(resolve => setImmediate(resolve))
            if (answer === 'refused') throw new Error('no readable subject')
            return { sub: answer }
          }
          return response
        },
      })
      h.env.verifyDestination = guard.verify
      h.env.destinationCurrent = guard.current
      h.env.pendingDestination = guard.pending
      const check = async () => {
        concurrent = true
        void guard.prime()
        await parsing
        assert.equal(guard.capture(), null, 'no prior identity while parsing')
        assert.equal(h.sent.length, 0)
      }
      if (phase === 'health') h.env.serverAnswers = async () => { await check(); return true }
      else h.placeAnswers(async () => { await check(); return { kind: 'room', areaId: 'office' } })
      if (phase === 'room-storage-full') h.memory.store.add = async () => { throw new Error('storage full') }
      await h.outbox.capture(phase === 'health' ? scan() : roomScan())
      assert.equal(h.sent.length, answer === 'original' ? 1 : 0, phase + ' ' + answer)
    }
  }
})

// ── A walk held while Apple's room screen is open (captureRoomForScan in src/main.ts) ─────────────

const heldWalk = (overrides: Partial<CapturedScan> = {}): CapturedScan =>
  scan('held', { hold: true, walk: { sessionId: 'sess-abc', arRunId: 'run-1' }, ...overrides })

test('a held walk is whole on the phone and this page does not send it; the next page does, once', async () => {
  const h = harness()
  const kept = await h.outbox.capture(heldWalk())
  assert.equal(kept.outcome, 'queued')
  assert.deepEqual([...h.memory.bodies.values()], [body(16, 'held')], 'the points, the path and the photos are stored')
  for (const trigger of ['load', 'timer', 'visible', 'online'] as const) await h.outbox.flush(trigger)
  assert.equal(h.sent.length, 0)
  assert.deepEqual(h.notices, [])
  // The app ends on Apple's screen, and is opened again.
  const next = harness({ store: h.memory })
  await next.outbox.start()
  await next.outbox.flush('timer')
  assert.deepEqual(next.sent.map((s) => s.filename), ['room-scan-held.glb'])
  assert.deepEqual((await next.outbox.list()).map((r) => [r.state, r.walk]), [['synced', { sessionId: 'sess-abc', arRunId: 'run-1' }]])
})

test('the save after a held walk takes its place in one write, and only that save is sent', async () => {
  for (const online of [true, false]) {
    const h = harness({ online })
    await h.outbox.capture(heldWalk())
    const stored: string[][] = []
    const { add } = h.memory.store
    h.memory.store.add = async (...args) => {
      await add(...args)
      stored.push([...h.memory.rows.values()].map((r) => r.filename))
    }
    await h.outbox.capture(scan('other', { scanKey: 'entry-2' }))
    await h.outbox.capture(scan('with-room'))
    assert.deepEqual(stored, [['room-scan-held.glb', 'room-scan-other.glb'], ['room-scan-other.glb', 'room-scan-with-room.glb']], 'another scan leaves it alone')
    h.setOnline(true)
    await h.outbox.flush('online')
    const next = harness({ store: h.memory })
    await next.outbox.start()
    assert.deepEqual([...h.sent, ...next.sent].map((s) => s.filename).sort(), ['room-scan-other.glb', 'room-scan-with-room.glb'])
  }
})

test('a walk that cannot be held says so, and is neither sent nor told of: the save goes on without the room', async () => {
  const h = harness()
  const { add } = h.memory.store
  h.memory.store.add = async () => { throw new Error('QuotaExceededError') }
  assert.equal((await h.outbox.capture(heldWalk())).outcome, 'failed')
  assert.equal(h.sent.length, 0)
  assert.deepEqual(h.notices, [])
  h.memory.store.add = add
  assert.equal((await h.outbox.capture(scan('after'))).outcome, 'uploaded')
  assert.deepEqual(h.sent.map((s) => s.filename), ['room-scan-after.glb'])
})

test('a save that cannot be kept is sent as it is, and the held walk stays until the server has that save', async () => {
  const h = harness()
  await h.outbox.capture(heldWalk())
  h.memory.store.add = async () => { throw new Error('QuotaExceededError') }
  h.answerWith(async () => json(400, { error: 'no' }))
  assert.equal((await h.outbox.capture(scan('with-room'))).outcome, 'failed')
  assert.deepEqual(h.notices, [], 'the walk is on this phone, so nobody is told that it is not')
  assert.deepEqual([...h.memory.rows.values()].map((r) => r.filename), ['room-scan-held.glb'])
  h.answerWith(async () => json(200, { filename: 'server-2.glb' }))
  // The page starts again as soon as it hears this, so the copy is gone by then.
  const { remove } = h.memory.store
  h.memory.store.remove = async (localId) => { await new Promise<void>((resolve) => setTimeout(resolve, 20)); await remove(localId) }
  assert.equal((await h.outbox.capture(scan('with-room'))).outcome, 'uploaded')
  assert.deepEqual([h.memory.rows.size, h.memory.bodies.size], [0, 0])
})

test('a held walk is sent on a retry, and Discard deletes it with its body', async () => {
  const h = harness()
  await h.outbox.capture(heldWalk())
  const [kept] = await h.outbox.list()
  assert.equal(await h.outbox.retry(kept!.localId), true)
  await h.outbox.flush('retry')
  assert.deepEqual(h.sent.map((s) => s.filename), ['room-scan-held.glb'])
  assert.equal((await h.outbox.list())[0]!.state, 'synced')
  const discarded = harness()
  await discarded.outbox.capture(heldWalk())
  await discarded.outbox.capture(scan('other', { scanKey: 'entry-2' }))
  await discarded.outbox.discardAutosaves('entry-1')
  assert.deepEqual((await discarded.outbox.list()).map((r) => r.filename), ['room-scan-other.glb'])
  const reload = harness({ store: discarded.memory })
  await reload.outbox.start()
  assert.equal(reload.sent.length, 0)
})
