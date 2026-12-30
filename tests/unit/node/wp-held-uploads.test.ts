/**
 * Held uploads: a scan the server refuses until the person signs in is kept, not given up on.
 *
 * It was lost three ways. A queued upload answered 401 or 403 was dropped after five passes, or after a day. After a
 * change of Scan server a queued upload was replayed with no token (the token goes only to the server set now), so it
 * was refused and then dropped the same way. And an export refused while the phone was online was never queued at all,
 * which in the phone apps left the only copy in memory.
 *
 * The worker's half of the same rules is in tests/unit/node/sw_offline_queue.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-held-uploads.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { exportToGLB, type ExportData, type ExportOptions } from '../../../src/export/gltf.ts'
import {
  HELD_SUFFIX,
  STALLED_SUFFIX,
  MAX_FLUSH_ATTEMPTS,
  MAX_QUEUE_AGE_MS,
  MAX_QUEUE_ITEMS,
  RETRY_HELD_EVENT,
  answerOverdueUploads,
  createPageUploadQueue,
  visibleQueueIds,
  holdScanUpload,
  indexedDbQueueStore,
  installPageUploadQueue,
  type QueueStore,
  type QueuedRequest,
  dropQueuedFrames,
} from '../../../src/page-upload-queue.ts'
import {
  KEEP_WAITING_MS,
  SEND_NOW_QUIET_MS,
  answerOverdue,
  overdueBannerText,
  overdueEnvironment,
  queueNoticeLines,
  showQueueNotice,
  unansweredUploads,
  type QueueMessage,
} from '../../../src/ui/queue-notice.ts'
import { apiBase, saveServerAddress, shellSessionToken } from '../../../src/shared/api-base.ts'
import { forgetDestination, primeDestination } from '../../../src/shared/scan-destination.ts'
import { installShellSession, keepPhonePairSession } from '../../../src/shared/shell-sign-in.ts'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../../../src/shared/storage-keys.ts'
import type { DetectionStore } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import { FakeDocument, FakeEvent, type FakeElement } from './support/fake-event-dom.ts'

const DAY = 24 * 60 * 60 * 1000
const SERVER = 'https://scan.example.test'
const text = (row: QueuedRequest) => new TextDecoder().decode(row.body)
/** Every notice, as plain objects: the types of the ones this file reads are newer than some it was run against. */
type Notice = Record<string, unknown> & { type: string, message?: string }

// ── A page queue over an in-memory store and a fake network ──────────────────────────────────────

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

/** Two servers, each taking only its own token; the page's session wrapper adds a token only for the server set now. */
function rig() {
  const store = memoryStore()
  const notices: Notice[] = []
  const sent: Array<{ url: string, token: string | null, body: string }> = []
  const page = { server: SERVER, token: null as string | null }
  const network = { down: true, unreachable: new Set<string>(), tokens: new Map<string, string>(), status: null as number | null, refuse: new Map<string, number>() }
  const clock = { now: 1_700_000_000_000 }
  let n = 0
  const queue = createPageUploadQueue({
    store,
    notify: (notice) => notices.push(notice as unknown as Notice),
    now: () => clock.now,
    random: () => `r${++n}`,
    server: () => page.server,
    credential: () => page.token,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      const origin = new URL(request.url).origin
      const token = origin === page.server ? page.token : null
      const body = await request.text()
      sent.push({ url: request.url, token, body })
      if (network.down || network.unreachable.has(origin)) throw new TypeError('Failed to fetch')
      const status = network.refuse.get(body) ?? network.status ?? (network.tokens.get(origin) === undefined || network.tokens.get(origin) === token ? 200 : 401)
      return new Response('{}', { status })
    },
  })
  const upload = (body: string, server = page.server, path = '/upload-scan') => queue.fetch(`${server}${path}`, { method: 'POST', body })
  return {
    store, notices, sent, page, network, clock, queue, upload,
    bodies: () => [...store.rows.values()].map(text).sort(),
    /** One pass, a minute after the last, as the page's timer runs it. */
    pass: async () => { clock.now += 60_000; await queue.flush() },
    ofType: (type: string) => notices.filter((notice) => notice.type === type),
  }
}

test('a queued scan refused with 401 or 403 is kept past the give-up count, and past a day', async () => {
  for (const status of [401, 403]) {
    const r = rig()
    await r.upload('the-scan')
    r.network.down = false
    r.network.status = status
    for (let i = 0; i < MAX_FLUSH_ATTEMPTS + 3; i++) await r.pass()
    assert.deepEqual(r.bodies(), ['the-scan'], `${status}: still there after more passes than a give-up takes`)
    assert.equal(r.ofType('offline-gave-up').length, 0)

    r.network.down = true
    r.clock.now += MAX_QUEUE_AGE_MS + 1
    await r.upload('a-newer-one')
    assert.deepEqual(r.bodies(), ['a-newer-one', 'the-scan'], `${status}: a day old, and not dropped when the next one is queued`)

    r.network.down = false
    r.network.status = null
    r.clock.now += 60 * 60 * 1000
    await r.queue.flush()
    assert.deepEqual(r.bodies(), [], `${status}: sent once the server takes it`)
  }
})

test('a held upload past thirty days is asked about and not dropped: the person\'s answer is the only thing that deletes it', async () => {
  const r = rig()
  await r.upload('the-scan')
  r.network.down = false
  r.network.status = 401
  await r.pass()
  r.network.down = true
  r.clock.now += 29 * DAY
  await r.upload('second')
  assert.ok(r.bodies().includes('the-scan'), 'kept at 29 days')
  assert.equal(r.ofType('offline-overdue').filter((notice) => notice['what'] === '1 scan upload').length, 0, 'and not asked about yet')
  r.notices.length = 0
  r.clock.now += 2 * DAY
  await r.upload('third')
  assert.ok(r.bodies().includes('the-scan'), 'still here past 30 days')
  assert.equal(r.ofType('offline-dropped').length, 0, 'and nothing says it was dropped')
  const ask = r.ofType('offline-overdue').at(-1)
  assert.deepEqual([ask?.['count'], ask?.['what']], [2, '2 scan uploads'], 'the held one, and the one queued two days before the last')
})

test('held scans are never dropped to make room: the new write is refused, and says why', async () => {
  const r = rig()
  for (let n = 0; n < MAX_QUEUE_ITEMS; n++) {
    r.clock.now += 1
    await r.upload(`scan-${n}`)
  }
  r.network.down = false
  r.network.status = 401
  await r.pass()
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  r.network.down = true
  r.notices.length = 0
  const response = await r.upload('one-more')
  assert.equal(response.status, 507, 'refused, so the caller keeps the scan and says so')
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  assert.ok(r.bodies().includes('scan-0'), 'the oldest held scan is still there')
  assert.equal(r.ofType('offline-dropped').length, 0)
  const [failed] = r.ofType('offline-queue-failed')
  assert.match(failed?.message ?? '', /full of scans waiting to be sent/)
})

test('a held summary gives way to a new scan, which is announced, and the held scans stay', async () => {
  const r = rig()
  await r.upload('summary', r.page.server, '/upload-summary')
  for (let n = 1; n < MAX_QUEUE_ITEMS; n++) {
    r.clock.now += 1
    await r.upload(`scan-${n}`)
  }
  r.network.down = false
  r.network.status = 401
  await r.pass()
  r.network.down = true
  r.notices.length = 0
  assert.equal((await r.upload('one-more')).status, 202)
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  assert.ok(!r.bodies().includes('summary'))
  assert.equal(r.ofType('offline-dropped')[0]?.message, 'Dropped 1 scan summary — the offline queue is full.')
})

test('after a change of Scan server, what was queued for the old one is kept, named, and sent on the way back', async () => {
  const a = 'https://a.example'
  const b = 'https://b.example'
  const r = rig()
  r.network.tokens.set(a, 'tokA').set(b, 'tokB')
  r.page.server = a
  r.page.token = 'tokA'
  await r.upload('for-a')

  r.page.server = b
  r.page.token = 'tokB'
  r.network.down = false
  for (let i = 0; i < MAX_FLUSH_ATTEMPTS + 3; i++) await r.pass()
  assert.deepEqual(r.bodies(), ['for-a'], 'replayed with no token, refused, and still there')
  assert.equal(r.ofType('offline-gave-up').length, 0)
  assert.equal(r.sent.filter((s) => !r.network.down && s.url.startsWith(a)).at(-1)?.token, null, 'the new server\'s token never goes to the old one')
  const held = r.ofType('offline-held').at(-1)
  assert.deepEqual([held?.['count'], held?.['here'], held?.['elsewhere']], [1, 0, ['a.example']])

  r.page.server = a
  r.page.token = 'tokA'
  await r.pass()
  assert.deepEqual(r.bodies(), [], 'sent with its own server\'s token')
  assert.equal(r.ofType('offline-held').at(-1)?.['count'], 0)
})

test('a server that is left and cannot be reached does not hold up what is queued for the new one', async () => {
  const a = 'https://a.example'
  const b = 'https://b.example'
  const r = rig()
  r.page.server = a
  await r.upload('for-a')
  r.page.server = b
  r.clock.now += 1
  await r.upload('for-b')
  r.network.down = false
  r.network.unreachable.add(a)
  await r.pass()
  assert.deepEqual(r.bodies(), ['for-a'])
})

test('a refused server is not sent the held body again every minute, but is after a new sign-in', async () => {
  const r = rig()
  r.network.tokens.set(SERVER, 'fresh')
  await r.upload('one')
  r.clock.now += 1
  await r.upload('two')
  r.network.down = false
  r.sent.length = 0
  for (let i = 0; i < 10; i++) await r.pass()
  assert.equal(r.sent.length, 1, 'one of them asked once; neither is sent again while the answer is known')
  r.page.token = 'fresh'
  await r.pass()
  assert.deepEqual(r.bodies(), [])
})

test('what was refused a moment ago is sent at once when the caller says something has changed', async () => {
  const r = rig()
  await r.upload('the-scan')
  r.network.down = false
  r.network.status = 401
  await r.pass()
  // Signed in, in a browser: the session is a cookie, so the queue holds no new token that it could notice.
  r.network.status = null
  await r.queue.flush()
  assert.deepEqual(r.bodies(), ['the-scan'], 'a plain pass leaves it alone for now')
  await r.queue.flush({ retryHeld: true })
  assert.deepEqual(r.bodies(), [])
})

test('a 403 about one upload does not keep the others from being sent', async () => {
  const r = rig()
  await r.upload('forbidden')
  r.clock.now += 1
  await r.upload('fine')
  r.network.down = false
  r.network.refuse.set('forbidden', 403)
  await r.pass()
  assert.deepEqual(r.bodies(), ['forbidden'])
})

test('held uploads are not read again on every pass while there is nothing to do with them', async () => {
  const r = rig()
  await r.upload('one')
  r.clock.now += 1
  await r.upload('two')
  r.network.down = false
  r.network.status = 401
  await r.pass()
  let reads = 0
  const getAll = r.store.getAll
  r.store.getAll = async () => {
    reads += 1
    return getAll()
  }
  await r.pass()
  await r.pass()
  assert.equal(reads, 0, 'a held scan can be large, and a pass runs every minute')
})

test('what the page says is held stays true past thirty days: the upload is still held, and is asked about', async () => {
  const r = rig()
  await r.upload('the-scan')
  r.network.down = false
  r.network.status = 401
  await r.pass()
  assert.equal(r.ofType('offline-held').at(-1)?.['count'], 1)
  r.network.down = true
  r.clock.now += 31 * DAY
  await r.upload('second')
  assert.equal(r.ofType('offline-held').at(-1)?.['count'], 1, 'nothing held went')
  assert.equal(r.ofType('offline-overdue').at(-1)?.['count'], 1)
})

test('a held upload is not given up for a server error or a dropped connection either', async () => {
  const r = rig()
  await r.upload('the-scan')
  r.network.down = false
  r.network.status = 401
  await r.pass()
  // After the sign-in the server is restarting behind its proxy, and then the phone loses the network.
  for (const fails of [() => { r.network.status = 503 }, () => { r.network.down = true }]) {
    fails()
    r.sent.length = 0
    for (let i = 0; i < MAX_FLUSH_ATTEMPTS + 3; i++) await r.queue.flush({ retryHeld: true })
    assert.equal(r.sent.length, MAX_FLUSH_ATTEMPTS + 3, 'it was tried each time')
    assert.deepEqual(r.bodies(), ['the-scan'])
    assert.equal(r.ofType('offline-gave-up').length, 0)
  }
})

// ── A refused upload handed to the queue: what cannot be stored, and what takes another's place ──
// True from hold() reads as "kept": the scanner then says the scan is saved and reloads, which drops the only copy.

/** A scan upload as the export builds one, for the calls that are handed the request itself. */
const scanRequest = (body: string) => new Request(`${SERVER}/upload-scan`, { method: 'POST', body })

test('a refused upload that the device cannot store is not reported as kept', async () => {
  const r = rig()
  r.store.put = async () => { throw new Error('QuotaExceededError') }
  assert.equal(await r.queue.hold(scanRequest('the-scan'), 401), false)
  assert.equal(r.store.rows.size, 0)
  assert.match(r.ofType('offline-queue-failed')[0]?.message ?? '', /storage is full/)
  assert.equal(r.ofType('offline-held').length, 0, 'nothing is said to be waiting')
})

test('with the queue full of held scans, one more refused scan is not reported as kept', async () => {
  const r = rig()
  for (let n = 0; n < MAX_QUEUE_ITEMS; n++) {
    r.clock.now += 1
    assert.equal(await r.queue.hold(scanRequest(`scan-${n}`), 401), true)
  }
  r.clock.now += 1
  assert.equal(await r.queue.hold(scanRequest('one-more'), 401), false)
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  assert.ok(!r.bodies().includes('one-more'))
  assert.equal(r.ofType('offline-queue-failed')[0]?.['reason'], 'queue-full')
})

test('a newer autosave that cannot be stored leaves the older held one where it was', async () => {
  const r = rig()
  const tag = { scanKey: 'scan-a', autoSaved: true }
  assert.equal(await r.queue.hold(scanRequest('autosave-one'), 401, tag), true)
  r.clock.now += 1
  r.store.put = async () => { throw new Error('QuotaExceededError') }
  assert.equal(await r.queue.hold(scanRequest('autosave-two'), 401, tag), false)
  assert.deepEqual(r.bodies(), ['autosave-one'], 'the only stored copy is not given up for one that was never written')
})

test('with the queue full of held autosaves, a newer one of a scan still takes its older one\'s place', async () => {
  const r = rig()
  const autosave = (scanKey: string, body: string) => r.queue.hold(scanRequest(body), 401, { scanKey, autoSaved: true })
  for (let n = 0; n < MAX_QUEUE_ITEMS; n++) {
    r.clock.now += 1
    assert.equal(await autosave(`scan-${n}`, `scan-${n} first`), true)
  }
  r.clock.now += 1
  assert.equal(await autosave('scan-0', 'scan-0 again'), true, 'it needs no room of its own')
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  assert.ok(r.bodies().includes('scan-0 again'))
  assert.ok(!r.bodies().includes('scan-0 first'))
})

// ── The export, refused while online ─────────────────────────────────────────────────────────────

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then(
      (buf) => {
        this.result = buf
        this.onloadend?.()
      },
      (err) => this.onerror?.(err),
    )
  }
}

/** The calls the queue makes on IndexedDB, with a request answered on a later task and a transaction completing after it. */
function fakeIndexedDB() {
  const stores = new Map<string, Map<string, QueuedRequest>>()
  /** Set `full` for a device with no room left: a write aborts its transaction and stores nothing. */
  const device = { full: false }
  const factory = {
    open: () => {
      const db = {
        objectStoreNames: { contains: (name: string) => stores.has(name) },
        createObjectStore: (name: string) => { stores.set(name, new Map()) },
        close: () => {},
        transaction: (name: string) => {
          const rows = stores.get(name)!
          let pending = 0
          const tx: { oncomplete?: () => void, onabort?: () => void, error?: Error, objectStore?: () => unknown } = {}
          const noRoom = () => {
            setTimeout(() => { tx.error = new Error('QuotaExceededError'); tx.onabort?.() }, 0)
            return {}
          }
          const request = (run: () => unknown) => {
            const req: { result?: unknown, onsuccess?: () => void } = {}
            pending++
            setTimeout(() => {
              req.result = run()
              req.onsuccess?.()
              pending--
              setTimeout(() => { if (pending === 0) tx.oncomplete?.() }, 0)
            }, 0)
            return req
          }
          tx.objectStore = () => ({
            getAllKeys: () => request(() => [...rows.keys()].sort()),
            getAll: () => request(() => [...rows.values()].map((row) => structuredClone(row))),
            get: (key: string) => request(() => structuredClone(rows.get(key))),
            put: (row: QueuedRequest) => (device.full ? noRoom() : request(() => { rows.set(row.id, structuredClone(row)) })),
            delete: (key: string) => request(() => { rows.delete(key) }),
          })
          return tx
        },
      }
      const open: { result: unknown, onupgradeneeded?: () => void, onsuccess?: () => void } = { result: db }
      setTimeout(() => {
        if (!stores.has('requests')) open.onupgradeneeded?.()
        open.onsuccess?.()
      }, 0)
      return open
    },
  }
  return { factory: factory as unknown as IDBFactory, device, rows: () => [...(stores.get('requests')?.values() ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)) }
}

const globals = globalThis as unknown as { FileReader: unknown, fetch: typeof fetch, indexedDB?: IDBFactory, location?: unknown, document?: unknown }
globals.FileReader = NodeFileReader

const store = { sessionId: 'local-held', detections: new Map(), currentRunDetections: () => new Map(), serverSessionOfThisRun: null } as unknown as DetectionStore
const pointCloud = {
  count: 24,
  toFloat32Array: () => Float32Array.from({ length: 72 }, (_, i) => (i % 3 === 1 ? 0 : 0.1 * Math.floor(i / 3))),
  boundingBox: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 2.3, y: 1, z: 1 } }),
  estimateFloorY: () => 0,
} as unknown as PointCloud
const scanOf = (scanId: string) => ({ scanId, projectId: null, areaId: null, sessionId: 'local-held', name: 'Unassigned scan', status: 'draft', capturedAt: 0 }) as unknown as ExportData['scanEntry']

/** Runs `work` in a page at SERVER whose database is a fresh fake and whose network is `network`. */
async function inPage(network: typeof fetch, work: (db: ReturnType<typeof fakeIndexedDB>) => Promise<void>): Promise<void> {
  const db = fakeIndexedDB()
  const before = globals.fetch
  globals.indexedDB = db.factory
  globals.location = new URL(`${SERVER}/`)
  globals.fetch = network
  try {
    await work(db)
  } finally {
    globals.fetch = before
    delete globals.indexedDB
    delete globals.location
  }
}

const refusing = (status: number) => (async () => new Response('Sign in with your Companion Account to use this Scan.', { status })) as typeof fetch
const exportScan = (scanId: string, options: ExportOptions) =>
  exportToGLB({ store, pointCloud, poseHistory: [], scanEntry: scanOf(scanId) }, { download: false, upload: true, ...options })

test('a scan the server refuses for sign-in while online is kept on the device', async () => {
  for (const status of [401, 403]) {
    await inPage(refusing(status), async (db) => {
      const result = await exportScan('scan-a', {})
      assert.equal(result.upload, 'queued-offline', `${status}: saved to send later, not failed`)
      assert.equal(result.heldForSignIn, true)
      const [row, more] = db.rows()
      assert.equal(more, undefined)
      assert.equal(row?.url, `${SERVER}/upload-scan`)
      assert.match(text(row!), new RegExp(`filename="${result.filename}"`), 'the GLB is in the stored body')
      assert.match(new Headers(row!.headers).get('content-type') ?? '', /^multipart\/form-data; boundary=/)
      assert.ok(!row!.headers.some(([name]) => name.toLowerCase() === 'authorization'))
    })
  }
})

test('in a page where no service worker and no queue would send it, the scan is not reported as kept', async () => {
  const page = globalThis as unknown as { window?: unknown }
  const workers = navigator as unknown as { serviceWorker?: unknown }
  await inPage(refusing(401), async (db) => {
    page.window = {}
    try {
      assert.equal((await exportScan('scan-a', {})).upload, 'failed', 'no worker registered: the person keeps the scan open')
      assert.equal(db.rows().length, 0)
      workers.serviceWorker = { getRegistration: async () => ({}) }
      assert.equal((await exportScan('scan-b', {})).upload, 'queued-offline', 'a registered worker sends it')
      assert.equal(db.rows().length, 1)
    } finally {
      delete workers.serviceWorker
      delete page.window
    }
  })
})

test('a server error is not held: the export fails as it did', async () => {
  await inPage(refusing(500), async (db) => {
    assert.equal((await exportScan('scan-a', {})).upload, 'failed')
    assert.equal(db.rows().length, 0)
  })
})

test('a refused export that the device cannot store is reported failed, so the person keeps the scan open', async () => {
  await inPage(refusing(401), async (db) => {
    db.device.full = true
    const result = await exportScan('scan-a', {})
    assert.equal(result.upload, 'failed')
    assert.equal(result.heldForSignIn, undefined)
    assert.equal(db.rows().length, 0)
  })
})

test('a newer save of a scan takes the place of its held autosaves, never of an export the person made', async () => {
  await inPage(refusing(401), async (db) => {
    const names = () => db.rows().map((row) => /filename="([a-z-]+)-\d{4}-/.exec(text(row))?.[1])
    await exportScan('scan-a', { autoSaved: true, filenamePrefix: 'autosave-one' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await exportScan('scan-b', { autoSaved: true, filenamePrefix: 'autosave-other-scan' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await exportScan('scan-a', { autoSaved: true, filenamePrefix: 'autosave-two' })
    assert.deepEqual(names(), ['autosave-other-scan', 'autosave-two'])
    await new Promise((resolve) => setTimeout(resolve, 5))
    await exportScan('scan-a', { filenamePrefix: 'exported-by-hand' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await exportScan('scan-a', { autoSaved: true, filenamePrefix: 'autosave-three' })
    assert.deepEqual(names(), ['autosave-other-scan', 'exported-by-hand', 'autosave-three'])
  })
})

test('autosaves queued offline and then refused are held once per scan', async () => {
  const network = { down: true }
  const send = (async () => {
    if (network.down) throw new TypeError('Failed to fetch')
    return new Response('refused', { status: 401 })
  }) as typeof fetch
  await inPage(send, async (db) => {
    const queue = createPageUploadQueue({ store: indexedDbQueueStore(db.factory), fetch: send, notify: () => {} })
    // Node's Request takes no relative address, as a browser's does.
    globals.fetch = ((input: RequestInfo | URL, init?: RequestInit) => queue.fetch(new URL(String(input), SERVER).href, init)) as typeof fetch
    for (const prefix of ['autosave-one', 'autosave-two', 'autosave-three']) {
      assert.equal((await exportScan('scan-a', { autoSaved: true, filenamePrefix: prefix })).upload, 'queued-offline')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(db.rows().length, 3, 'queued offline, each is kept as before')
    network.down = false
    await queue.flush()
    assert.equal(db.rows().length, 1)
    assert.match(text(db.rows()[0]!), /filename="autosave-three-/)
  })
})

// ── What the person is told ──────────────────────────────────────────────────────────────────────

interface FakeElement {
  tagName: string
  id: string
  textContent: string
  href?: string
  target?: string
  children: FakeElement[]
  attributes: Record<string, string>
  style: Record<string, string>
}

/** Enough of a document for the two status lines and the banner. */
function fakeDocument() {
  const make = (tagName: string): FakeElement & Record<string, unknown> => {
    let parent: FakeElement | null = null
    const element = {
      tagName: tagName.toUpperCase(),
      id: '',
      textContent: '',
      className: '',
      children: [] as FakeElement[],
      attributes: {} as Record<string, string>,
      style: {} as Record<string, string>,
      setAttribute: (name: string, value: string) => { element.attributes[name] = value },
      getAttribute: (name: string) => element.attributes[name] ?? null,
      append: (...nodes: Array<FakeElement & { adopt(p: FakeElement): void }>) => { for (const node of nodes) { node.adopt(element); element.children.push(node) } },
      appendChild: (node: FakeElement & { adopt(p: FakeElement): void }) => { element.append(node); return node },
      insertBefore: (node: FakeElement & { adopt(p: FakeElement): void }, before: FakeElement | null) => {
        node.adopt(element)
        element.children.splice(before ? element.children.indexOf(before) : element.children.length, 0, node)
        return node
      },
      get parentElement() { return parent },
      adopt: (to: FakeElement) => { parent = to },
      remove: () => { parent?.children.splice(parent.children.indexOf(element), 1); parent = null },
      addEventListener: () => {},
    }
    return element
  }
  const body = make('body')
  const find = (from: FakeElement, id: string): FakeElement | null =>
    from.id === id ? from : from.children.reduce<FakeElement | null>((found, child) => found ?? find(child, id), null)
  return {
    body,
    createElement: make,
    getElementById: (id: string) => find(body, id),
    addEventListener: () => {},
    visibilityState: 'visible',
  }
}

const everything = (element: FakeElement): FakeElement[] => [element, ...element.children.flatMap(everything)]

test('the person is told what waits, why, and how to send it, with a sign-in that keeps the page open', () => {
  const document = fakeDocument()
  globals.document = document
  globals.location = new URL(`${SERVER}/?mock=1`)
  try {
    const held = { type: 'offline-held', count: 2, scans: 1, what: '1 scan upload and 1 scan summary', here: 2, elsewhere: [], added: true }
    showQueueNotice(held as QueueMessage)
    const banner = document.getElementById('queue-held-banner')
    assert.ok(banner, 'a banner is up')
    const words = everything(banner).map((element) => element.textContent).join(' ')
    assert.match(words, /1 scan upload and 1 scan summary are waiting on this device: the server asked you to sign in\./)
    assert.match(words, /30 days/)
    const link = everything(banner).find((element) => element.tagName === 'A')
    assert.equal(link?.href, '/authenticate/oidc?redirect=%2F%3Fmock%3D1')
    assert.equal(link?.target, '_blank', 'over the editor, unsaved work is not navigated away from')

    showQueueNotice({ ...held, count: 1, what: '1 scan upload', here: 0, elsewhere: ['a.example'] } as QueueMessage)
    const other = document.getElementById('queue-held-banner')!
    const otherWords = everything(other).map((element) => element.textContent).join(' ')
    assert.match(otherWords, /1 scan upload is waiting on this device for a\.example/)
    assert.match(otherWords, /Set that server as your Scan server again and sign in/)
    assert.equal(everything(other).some((element) => element.tagName === 'A'), false, 'signing in here would not send it')

    showQueueNotice({ ...held, count: 0, scans: 0, what: '', here: 0, added: false } as QueueMessage)
    assert.equal(document.getElementById('queue-held-banner'), null, 'gone once nothing waits')
  } finally {
    delete globals.document
    delete globals.location
  }
})

test('on the scanner the banner sits on Home, and is not put over a scan in progress', () => {
  const document = fakeDocument()
  const element = (id: string) => Object.assign(document.createElement('div'), { id }) as ReturnType<typeof document.createElement>
  const start = element('start-screen')
  const body = element('home-body')
  const status = element('status-text')
  ;(start['append'] as (node: unknown) => void)(body)
  ;(document.body['append'] as (...nodes: unknown[]) => void)(start, status)
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  try {
    const held = { type: 'offline-held', count: 1, scans: 1, what: '1 scan upload', here: 1, elsewhere: [], added: true }
    showQueueNotice(held as QueueMessage)
    assert.deepEqual(body.children.map((child) => child.id), ['queue-held-banner'], 'at the head of Home\'s page, under its top bar')
    assert.deepEqual(start.children.map((child) => child.id), ['home-body'])
    const link = everything(document.getElementById('queue-held-banner')!).find((found) => found.tagName === 'A')
    assert.equal(link?.target, undefined, 'the start screen holds nothing to lose, so the sign-in is the account row\'s own')

    // Scanning begins, and the start screen goes with what is on it.
    ;(start['remove'] as () => void)()
    showQueueNotice({ ...held, count: 2, what: '2 scan uploads' } as QueueMessage)
    assert.equal(document.getElementById('queue-held-banner'), null)
    assert.match(status.textContent, /2 scan uploads kept on this device/, 'the status line still says it')
  } finally {
    delete globals.document
    delete globals.location
  }
})

test('the status lines say a sign-in is wanted once, when something new is held', () => {
  const held = { type: 'offline-held', count: 1, scans: 1, what: '1 scan upload', here: 1, elsewhere: [], added: true }
  assert.deepEqual(queueNoticeLines(held as QueueMessage), {
    autosave: 'Waiting for sign-in',
    status: 'The server asked you to sign in\n• 1 scan upload kept on this device',
    priority: 'sticky',
  })
  assert.equal(queueNoticeLines({ ...held, added: false } as QueueMessage), null)
  assert.equal(queueNoticeLines({ type: 'offline-queue-failed', reason: 'queue-full', message: 'full' } as QueueMessage)?.autosave, 'Not saved - sign in to free the queue')
})

/** A document with real clicks and visibility changes (support/fake-event-dom.ts) and no start screen, as the editor is. */
function editorPage() {
  const document = new FakeDocument()
  return Object.assign(document, {
    visibilityState: 'visible',
    getElementById: (id: string) => document.body.findAll((element) => element.id === id)[0] ?? null,
  })
}
const oneHeld = { type: 'offline-held', count: 1, scans: 1, what: '1 scan upload', here: 1, elsewhere: [] as string[], added: true }
const noneHeld = { ...oneHeld, count: 0, scans: 0, what: '', here: 0, added: false }

test('"Not now" keeps the banner closed until something new is held, or it would say something else', () => {
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  const banner = () => document.getElementById('queue-held-banner')
  const notNow = () => banner()!.findAll((element) => element.textContent === 'Not now')[0]!.click()
  try {
    showQueueNotice(oneHeld)
    notNow()
    assert.equal(banner(), null)
    // Every later pass of the queue says again what still waits.
    showQueueNotice({ ...oneHeld, added: false })
    assert.equal(banner(), null, 'it was closed, and nothing has changed')
    showQueueNotice(oneHeld)
    assert.ok(banner(), 'something new is held, so it is back')
    notNow()
    showQueueNotice({ ...oneHeld, count: 2, what: '2 scan uploads', added: false })
    assert.ok(banner(), 'it would say something else, so it is back')
  } finally {
    showQueueNotice(noneHeld) // clears what the module remembers between pages
    delete globals.document
    delete globals.location
  }
})

test('a blocked service worker does not interrupt the page retry or reject in the background', async () => {
  const events: string[] = []
  const page = globalThis as unknown as { dispatchEvent?: (event: Event) => boolean }
  const workers = navigator as unknown as { serviceWorker?: unknown }
  page.dispatchEvent = event => { events.push(event.type); return true }
  try {
    workers.serviceWorker = { ready: Promise.resolve(undefined) }
    overdueEnvironment.sendNow()
    await new Promise(resolve => setImmediate(resolve))
    workers.serviceWorker = { ready: Promise.reject(Error('Registration disabled')) }
    overdueEnvironment.sendNow()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events, [RETRY_HELD_EVENT, RETRY_HELD_EVENT])
  } finally {
    delete page.dispatchEvent
    delete workers.serviceWorker
  }
})

test('coming back from the sign-in tries the held uploads, for ten minutes and no longer', async (t) => {
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  let now = 1_700_000_000_000
  t.mock.method(Date, 'now', () => now)
  const events: string[] = []
  const page = globalThis as unknown as { dispatchEvent?: (event: Event) => boolean }
  page.dispatchEvent = (event) => { events.push(event.type); return true }
  const asked: unknown[] = []
  const workers = navigator as unknown as { serviceWorker?: unknown }
  workers.serviceWorker = { ready: Promise.resolve({ active: { postMessage: (message: unknown) => asked.push(message) } }) }
  const show = async (visibility: string) => {
    document.visibilityState = visibility
    document.dispatchEvent(new FakeEvent('visibilitychange'))
    await new Promise((resolve) => setImmediate(resolve))
  }
  try {
    showQueueNotice(oneHeld)
    document.getElementById('queue-held-banner')!.findAll((element) => element.textContent === 'Sign in')[0]!.click()
    await show('hidden')
    assert.deepEqual(events, [], 'leaving the page is not coming back to it')
    now += 9 * 60_000
    await show('visible')
    assert.deepEqual(events, [RETRY_HELD_EVENT], 'the page\'s queue is told to try')
    assert.deepEqual(asked, [{ type: 'flushQueue' }], 'and so is the worker\'s')
    now += 2 * 60_000
    await show('visible')
    assert.equal(events.length, 1, 'a sign-in that was given up does not send again on every later visit')
    assert.equal(asked.length, 1)
  } finally {
    showQueueNotice(noneHeld)
    delete globals.document
    delete globals.location
    delete page.dispatchEvent
    delete workers.serviceWorker
  }
})

test('the app\'s own sign-in has the held uploads tried at once', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /if \(signedIn\) window\.dispatchEvent\(new Event\(RETRY_HELD_EVENT\)\)/)
})

// ── The question about uploads that waited too long ───────────────────────────────────────────────

const AGED = `1699000000000-scan-aaaa`
const AGED_HELD = `1699000000001-scan-bbbb${HELD_SUFFIX}`
const STALLED = `1699900000000-summary-cccc${STALLED_SUFFIX}`

test('the question names what is on the device and why each is asked about, and says nothing is deleted without Delete', () => {
  assert.equal(overdueBannerText([AGED]), '1 scan upload is still on this device: 1 has waited more than a day. Nothing is deleted unless you choose Delete.')
  assert.equal(
    overdueBannerText([AGED, AGED_HELD, STALLED]),
    `2 scan uploads and 1 scan summary are still on this device: 1 has waited more than a day, 1 has waited more than 30 days for a sign-in, 1 could not be sent after ${MAX_FLUSH_ATTEMPTS} tries. Nothing is deleted unless you choose Delete.`,
  )
})

test('what the person has just answered for is not asked about again until its time, a stalled one by the id it will have when revived', () => {
  const now = 1_700_000_000_000
  const plain = STALLED.slice(0, -STALLED_SUFFIX.length)
  assert.deepEqual(unansweredUploads([AGED, STALLED], {}, now), [AGED, STALLED])
  assert.deepEqual(unansweredUploads([AGED, STALLED], { [AGED]: now + 1 }, now), [STALLED])
  assert.deepEqual(unansweredUploads([AGED, STALLED], { [AGED]: now, [plain]: now + 1 }, now), [AGED], 'at its time it is asked again')
})

/** The calls the question makes on the device, replaced: an in-memory queue, a note kept in memory, a clock, and what "send" did. */
function overdueRig() {
  const store = memoryStore()
  const noted = new Map<string, string>()
  const clock = { now: 1_700_000_000_000 }
  const sent: string[] = []
  const before = { ...overdueEnvironment }
  Object.assign(overdueEnvironment, {
    store: () => store,
    storage: () => ({ getItem: (key: string) => noted.get(key) ?? null, setItem: (key: string, value: string) => { noted.set(key, value) } }) as unknown as Storage,
    now: () => clock.now,
    sendNow: () => { sent.push('send') },
  })
  const row = (id: string, body: string): QueuedRequest => ({ id, url: `${SERVER}/upload-scan`, method: 'POST', headers: [], body: new TextEncoder().encode(body).buffer as ArrayBuffer, createdAt: 0, attempts: id.endsWith(STALLED_SUFFIX) ? MAX_FLUSH_ATTEMPTS : 0 })
  store.rows.set(AGED, row(AGED, 'aged'))
  store.rows.set(STALLED, row(STALLED, 'stalled'))
  return {
    store, clock, sent, noted,
    restore: () => { Object.assign(overdueEnvironment, before) },
    ask: (ids = [AGED, STALLED]) => showQueueNotice({ type: 'offline-overdue', ids, count: ids.length, what: '' } as QueueMessage),
    settle: () => new Promise((resolve) => setImmediate(resolve)),
  }
}

test('the question is a banner with Send now, Keep waiting and Delete, over the editor like the held banner', () => {
  const rig = overdueRig()
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  try {
    rig.ask()
    const banner = document.getElementById('queue-overdue-banner')
    assert.ok(banner, 'a banner is up')
    const labels = banner.findAll((element) => element.tagName === 'BUTTON').map((element) => element.textContent)
    assert.deepEqual(labels, ['Send now', 'Keep waiting', 'Delete'])
    assert.match(banner.getAttribute('data-words') ?? '', /Nothing is deleted unless you choose Delete/)
    assert.equal(rig.store.rows.size, 2, 'asking deletes nothing')
    // Said again by every pass of the queue: the same words are left alone.
    rig.ask()
    assert.equal(document.body.findAll((element) => element.id === 'queue-overdue-banner').length, 1)
    // Nothing waits any longer: the question is withdrawn.
    rig.ask([])
    assert.equal(document.getElementById('queue-overdue-banner'), null)
  } finally {
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

test('Keep waiting keeps everything, lets a stalled upload be tried again, and quiets the question for a day', async () => {
  const rig = overdueRig()
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  try {
    rig.ask()
    document.getElementById('queue-overdue-banner')!.findAll((element) => element.textContent === 'Keep waiting')[0]!.click()
    await rig.settle()
    assert.deepEqual([...rig.store.rows.keys()].sort(), [AGED, STALLED.slice(0, -STALLED_SUFFIX.length)].sort(), 'both kept; the stalled one is no longer set aside')
    assert.equal(rig.store.rows.get(STALLED.slice(0, -STALLED_SUFFIX.length))?.attempts, 0)
    assert.deepEqual(rig.sent, [], 'and nothing was told to send')
    assert.equal(document.getElementById('queue-overdue-banner'), null)

    rig.ask()
    assert.equal(document.getElementById('queue-overdue-banner'), null, 'the next pass says the same, and it is not asked again')
    rig.clock.now += KEEP_WAITING_MS + 1
    rig.ask()
    assert.ok(document.getElementById('queue-overdue-banner'), 'a day later it is')
  } finally {
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

test('Send now keeps everything, has the queues try at once, and leaves a failed try an hour before it asks again', async () => {
  const rig = overdueRig()
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  try {
    rig.ask()
    document.getElementById('queue-overdue-banner')!.findAll((element) => element.textContent === 'Send now')[0]!.click()
    await rig.settle()
    assert.deepEqual(rig.sent, ['send'])
    assert.equal(rig.store.rows.size, 2)
    rig.clock.now += SEND_NOW_QUIET_MS - 1
    rig.ask()
    assert.equal(document.getElementById('queue-overdue-banner'), null)
    rig.clock.now += 2
    rig.ask()
    assert.ok(document.getElementById('queue-overdue-banner'))
  } finally {
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

test('Delete asks twice, and deletes only what the question named, only on the second tap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = overdueRig()
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  const other = `1699900000009-scan-zzzz`
  rig.store.rows.set(other, { ...rig.store.rows.get(AGED)!, id: other })
  try {
    rig.ask([AGED, STALLED])
    const remove = () => document.getElementById('queue-overdue-banner')!.findAll((element) => element.textContent.startsWith('Delete') || element.textContent.startsWith('Tap again'))[0]!
    remove().click()
    await rig.settle()
    assert.equal(rig.store.rows.size, 3, 'one tap deletes nothing')
    assert.equal(remove().textContent, 'Tap again to delete them')
    t.mock.timers.tick(7000)
    assert.equal(remove().textContent, 'Delete', 'and the question goes back to what it was if the second tap does not come')
    remove().click()
    remove().click()
    await rig.settle()
    assert.deepEqual([...rig.store.rows.keys()], [other], 'the two it named are gone and the other is not')
    assert.equal(document.getElementById('queue-overdue-banner'), null)
    assert.deepEqual(rig.sent, [], 'a deletion tells nothing to send')
  } finally {
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

test('deleting a held upload says again what is still held, so the other banner does not keep counting it', async () => {
  const rig = overdueRig()
  const document = editorPage()
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  rig.store.rows.set(AGED_HELD, { ...rig.store.rows.get(AGED)!, id: AGED_HELD })
  const keptHeld = `1699000000002-scan-dddd${HELD_SUFFIX}`
  rig.store.rows.set(keptHeld, { ...rig.store.rows.get(AGED)!, id: keptHeld })
  try {
    showQueueNotice({ ...oneHeld, count: 2, what: '2 scan uploads', here: 2 } as QueueMessage)
    const said = () => document.getElementById('queue-held-banner')!.getAttribute('data-words') ?? ''
    assert.match(said(), /^2 scan uploads are waiting/)
    await answerOverdue([AGED_HELD], 'delete')
    assert.deepEqual([...rig.store.rows.keys()].sort(), [AGED, keptHeld, STALLED].sort())
    assert.match(said(), /^1 scan upload is waiting/)
  } finally {
    showQueueNotice(noneHeld)
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

test('the question sits on Home as the held banner does, and is not put over a scan in progress', () => {
  const rig = overdueRig()
  const document = fakeDocument()
  const element = (id: string) => Object.assign(document.createElement('div'), { id }) as ReturnType<typeof document.createElement>
  const start = element('start-screen')
  const body = element('home-body')
  const status = element('status-text')
  ;(start['append'] as (node: unknown) => void)(body)
  ;(document.body['append'] as (...nodes: unknown[]) => void)(start, status)
  globals.document = document
  globals.location = new URL(`${SERVER}/`)
  try {
    rig.ask()
    assert.deepEqual(body.children.map((child) => child.id), ['queue-overdue-banner'], 'at the head of Home\'s page, under its top bar')
    assert.deepEqual(start.children.map((child) => child.id), ['home-body'])
    ;(start['remove'] as () => void)()
    rig.ask([AGED])
    assert.equal(document.getElementById('queue-overdue-banner'), null, 'a scan under way is not interrupted')
  } finally {
    rig.restore()
    delete globals.document
    delete globals.location
  }
})

// ── What the scanner itself says about a held scan (src/main.ts) ──────────────────

test('the scanner says a held scan waits for a sign-in, not for the network', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('\nfunction autosaveOutcomeText(')
  assert.notEqual(from, -1, 'main.ts declares autosaveOutcomeText')
  const source = stripTypeScriptTypes(main.slice(from + 1, main.indexOf('\n}\n', from) + 3))
  const autosaveOutcomeText = new Function(`${source}\nreturn autosaveOutcomeText`)() as (result: object, time: string) => string
  assert.equal(autosaveOutcomeText({ upload: 'queued-offline', heldForSignIn: true }, '12:00'), 'Waiting for sign-in')
  assert.equal(autosaveOutcomeText({ upload: 'queued-offline' }, '12:00'), 'Saved offline - sync pending')
  // Stop is told 'queued' by the scan host, so the reason is kept from the save's own answer.
  assert.match(main, /savedScanNeedsSignIn = result\.heldForSignIn === true/)
})

test('once the scan store lost its database, autosave never says the walk is on this phone', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('\nfunction onPhoneLine(')
  assert.notEqual(from, -1, 'main.ts declares onPhoneLine')
  const source = stripTypeScriptTypes(main.slice(from + 1, main.indexOf('\n}\n', from) + 3))
  const onPhoneLine = new Function(`${source}\nreturn onPhoneLine`)() as (line: string, keptOnPhone: boolean) => string
  assert.equal(onPhoneLine('On phone. Saves when you stop', true), 'On phone. Saves when you stop')
  assert.equal(onPhoneLine('On phone. Saves when you stop', false), "Phone storage is full. This walk isn't kept on the phone.")
  const start = main.indexOf('async function runAutoSave(')
  const body = main.slice(start, main.indexOf('\n  arOverlay.mount(', start))
  assert.match(body, /const keptOnPhone = !store\.lostDatabase && !store\.hasUnsavedPhotos && snapshotKept/)
  for (const line of ['On phone. Saves when you stop', 'Photos kept on this phone', 'Autosaved locally']) {
    const said = body.split(`'${line}'`).length - 1
    assert.ok(said > 0, `runAutoSave says '${line}'`)
    assert.equal(body.split(new RegExp(`onPhoneLine\\([^\\n]*'${line}'`)).length - 1, said, `every '${line}' goes through onPhoneLine`)
  }
  // After the upload the store is asked again, since the browser can close its database while the export runs. A scan the
  // outbox kept is on this phone even then.
  const exported = body.indexOf('await exportToGLB(')
  const askedAgain = body.search(/const walkOnPhone = result\.keptOnDevice === true \|\| \(!store\.lostDatabase && !store\.hasUnsavedPhotos && snapshotKept\)/)
  assert.ok(exported !== -1 && askedAgain > exported, 'the line after the upload asks the outbox and the store again')
  // An upload that failed says the walk is only on this phone, so it goes through it too. One the server took does not.
  assert.match(body, /result\.uploadedFilename \|\| result\.upload === 'queued-offline' \? autosaveOutcomeText\(result, time\) : onPhoneLine\(autosaveOutcomeText\(result, time\), walkOnPhone\)/)
  // So does the sticky line a failed upload leaves on the scanner.
  const sticky = body.match(/if \(result\.upload === 'failed'\) overlay\.setStatus\(`([^`]*)`, 'sticky'\)/)
  assert.ok(sticky, 'a failed autosave upload leaves a sticky line')
  const stickyLine = (walkOnPhone: boolean) => sticky[1]!.replaceAll('\\n', '\n')
    .replace(/\$\{onPhoneLine\('([^']*)', walkOnPhone\)\}/, (_all, line: string) => onPhoneLine(line, walkOnPhone))
  assert.equal(stickyLine(true), '⚠ Server did not take the scan\n• It is only on this phone')
  assert.equal(stickyLine(false), "⚠ Server did not take the scan\n• Phone storage is full. This walk isn't kept on the phone.")
  assert.doesNotMatch(body, /'[^'\n]*It is only on this phone'(?!, walkOnPhone\))/, 'no line says only on this phone without asking the store')
})

test('an upload kept for a server with sign-in off goes with the token this phone holds there, and with an empty header when it holds none', async () => {
  // Such a server reads no token. The login a Companion Hub puts in front of it lets nothing in without one.
  const saved = new Map([[SCAN_SERVER_KEY, SERVER], [SHELL_SESSION_KEY, 'synthetic-first']])
  const sent: Array<string | null> = []
  let offline = false
  const stand: Record<string, unknown> = {
    location: new URL('https://localhost/'),
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value) },
      removeItem: (key: string) => { saved.delete(key) },
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      if (offline) throw new TypeError('Offline')
      const request = new Request(input, init)
      if (request.url.endsWith('/authenticate/whoami?optional=1')) return new Response('', { status: 404 })
      if (request.url.endsWith('/authenticate/status')) return Response.json({ enabled: false })
      sent.push(request.headers.get('Authorization'))
      return Response.json({ ok: true })
    },
  }
  const before = Object.keys(stand).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  try {
    for (const expected of ['Bearer synthetic-first', '']) {
      if (!expected) saved.delete(SHELL_SESSION_KEY)
      forgetDestination()
      const store = memoryStore()
      const queue = createPageUploadQueue({ store, fetch: globalThis.fetch, notify: () => {}, server: apiBase, credential: shellSessionToken })
      const destination = await primeDestination()
      if (expected) assert.match(destination?.hubScope ?? '', /^[0-9a-f-]{36}$/)
      assert.deepEqual(destination, { server: SERVER, subject: null, ...(expected ? { hubScope: destination?.hubScope } : {}) })
      offline = true
      assert.equal((await queue.fetch(SERVER + '/upload-summary', { method: 'POST', body: 'summary' })).status, 202)
      offline = false
      await queue.flush()
      assert.equal(store.rows.size, 0)
      assert.equal(sent.pop(), expected)
      assert.deepEqual(sent, [])
    }
  } finally {
    forgetDestination()
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('a native upload may join only the signed owner lookup running when it started', async () => {
  const saved = new Map([[SCAN_SERVER_KEY, SERVER], [SHELL_SESSION_KEY, 'synthetic-first']])
  let answer!: (reply: Response) => void
  let called!: () => void
  const stand: Record<string, unknown> = {
    location: new URL('https://localhost/'),
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value) },
      removeItem: (key: string) => { saved.delete(key) },
    },
    fetch: () => new Promise<Response>(resolve => { answer = resolve; called() }),
  }
  const before = Object.keys(stand).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  try {
    for (const scenario of ['verified', 'switched', 'server changed', 'denied', 'late lookup', 'different origin', 'unsigned']) {
      forgetDestination()
      saved.set(SCAN_SERVER_KEY, SERVER)
      if (scenario === 'unsigned') saved.delete(SHELL_SESSION_KEY)
      else saved.set(SHELL_SESSION_KEY, 'synthetic-first')
      const lookup = new Promise<void>(resolve => { called = resolve })
      const store = memoryStore()
      let fail!: () => void
      const queue = createPageUploadQueue({
        store, notify: () => {}, server: apiBase, credential: shellSessionToken,
        fetch: () => new Promise<Response>((_, reject) => { fail = () => reject(new TypeError('Offline')) }),
      })
      const start = async () => {
        const request = primeDestination()
        await lookup
        return { request }
      }
      const check = scenario === 'late lookup' ? null : await start()
      const origin = scenario === 'different origin' ? 'https://other.example.test' : SERVER
      const upload = queue.fetch(origin + '/upload-scan', { method: 'POST', body: 'model' })
      const { request } = check ?? await start()
      if (scenario === 'switched') saved.set(SHELL_SESSION_KEY, 'synthetic-second')
      if (scenario === 'server changed') saved.set(SCAN_SERVER_KEY, 'https://other.example.test')
      fail()
      await Promise.resolve()
      answer(scenario === 'denied' ? new Response('', { status: 401 }) : Response.json({ sub: 'account-a' }))
      await request
      assert.equal((await upload).status, 202, scenario)
      const [stored] = await store.getAll()
      assert.ok(stored, scenario)
      assert.deepEqual(stored.destination, scenario === 'verified' ? { server: SERVER, subject: 'account-a' } : undefined, scenario)
      assert.ok(!JSON.stringify(stored).includes('synthetic-first'))
    }
  } finally {
    forgetDestination()
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

// A server with sign-in disabled answers optional identity probes with 204, or 404 on older versions.
for (const identityStatus of [200, 204, 404]) test('switching accounts never adopts queued requests on ' +
  (identityStatus === 200 ? 'an authenticated Scan server' : `a Hub with inner sign-in disabled (${identityStatus})`), async () => {
  const hubOnly = identityStatus !== 200
  const saved = new Map([[SCAN_SERVER_KEY, SERVER], [SHELL_SESSION_KEY, 'synthetic-first']])
  const sent: string[] = []
  let offline = false
  const stand: Record<string, unknown> = {
    location: new URL('https://localhost/'),
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value) },
      removeItem: (key: string) => { saved.delete(key) },
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      if (offline) throw new TypeError('Offline')
      const token = request.headers.get('Authorization')
      const sub = token === 'Bearer synthetic-second' ? 'account-b' : 'account-a'
      if (request.url.endsWith('/authenticate/whoami?optional=1')) return hubOnly ? new Response(null, { status: identityStatus }) : Response.json({ sub })
      if (request.url.endsWith('/authenticate/status')) return Response.json({ enabled: false })
      sent.push([sub, await request.text(), request.redirect, request.credentials].join(' '))
      return Response.json({ ok: true })
    },
  }
  const before = Object.keys(stand).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  try {
    forgetDestination()
    installShellSession()
    const store = memoryStore()
    const create = () => createPageUploadQueue({
      store, fetch: globalThis.fetch, notify: () => {}, server: apiBase, credential: shellSessionToken,
    })
    const queue = create()
    const owner = await primeDestination()
    assert.equal(owner?.subject, hubOnly ? null : 'account-a')
    if (hubOnly) assert.ok(owner?.hubScope)
    offline = true
    for (const path of ['/upload-summary', '/sessions/sample/finalize']) {
      assert.equal((await queue.fetch(SERVER + path, { method: 'POST', body: path })).status, 202)
    }
    const held = (body: string) => queue.hold(new Request(SERVER + '/upload-scan', { method: 'POST', body }),
      401, { scanKey: 'same-key', autoSaved: true })
    assert.equal(await held('scan-a'), true)
    const originals = await store.getAll()
    for (const row of originals) assert.deepEqual(row.destination, owner)
    assert.ok(!JSON.stringify(originals).includes('synthetic-first'))
    const legacy = { ...originals[0]!, id: '1700000000000-summary-old' }
    if (hubOnly) legacy.destination = { server: SERVER, subject: null }
    else delete legacy.destination
    await store.put(legacy)
    offline = false
    // A stalled summary and a held export can prompt even when neither is sent.
    const notices: Notice[] = []
    const pending = memoryStore()
    const questions = createPageUploadQueue({
      store: pending, fetch: globalThis.fetch, notify: note => notices.push(note as Notice), server: apiBase,
    })
    const owned = [AGED_HELD, STALLED]
    await pending.put({ ...originals[2]!, id: AGED_HELD })
    await pending.put({ ...originals[0]!, id: STALLED })
    await pending.put(legacy)
    await questions.reportOverdue()
    assert.deepEqual(notices.at(-1)?.ids, [...owned].sort())
    const stalePrompt = (await pending.getAll()).map(item => item.id)
    saved.set(SHELL_SESSION_KEY, 'synthetic-renewal')
    forgetDestination()
    assert.deepEqual(await primeDestination(), owner, 'token rotation preserves the login')
    assert.equal(await keepPhonePairSession(SERVER, 'synthetic-second'), true)
    await queue.flush({ retryHeld: true })
    assert.deepEqual(sent, [])
    assert.deepEqual(await store.getAll(), [...originals, legacy])
    await questions.reportOverdue()
    assert.deepEqual(notices.at(-1)?.ids, [], 'withdraw old counts and action IDs')
    await questions.flush()
    assert.equal(notices.filter(n => n.type === 'offline-held').at(-1)?.count, 0)
    assert.deepEqual(await visibleQueueIds(pending, stalePrompt), [])
    assert.equal(await answerOverdueUploads(pending, stalePrompt, 'revive'), 0)
    assert.equal(await answerOverdueUploads(pending, stalePrompt, 'delete'), 0)
    assert.deepEqual(await pending.keys(), stalePrompt, 'an old confirmation cannot affect another login')
    const mine = { ...originals[0]!, id: AGED, destination: (await primeDestination())! }
    await pending.put(mine)
    assert.deepEqual(await visibleQueueIds(pending, await pending.keys()), [AGED])
    assert.equal(await answerOverdueUploads(pending, await pending.keys(), 'delete'), 1)
    assert.deepEqual(await pending.keys(), stalePrompt)
    assert.equal(await held('scan-b'), true)
    assert.equal(store.rows.size, 5, 'the second account cannot replace the first account’s held autosave')
    if (hubOnly) {
      const second = await primeDestination()
      assert.ok(second?.hubScope && second.hubScope !== owner?.hubScope)
      await create().flush({ retryHeld: true })
      assert.deepEqual(sent, ['account-b scan-b error omit'])
      assert.deepEqual(await store.getAll(), [...originals, legacy])
      // A's direct export was refused after B signed in. Keep its original owner.
      const late = new Request(SERVER + '/upload-scan', { method: 'POST', body: 'late-a' })
      assert.equal(await queue.hold(late, 403, { scanKey: 'late' }, owner), true)
      await create().flush({ retryHeld: true })
      assert.deepEqual(sent, ['account-b scan-b error omit'])
      assert.deepEqual((await store.getAll()).find(item => item.scanKey === 'late')?.destination, owner)
      return
    }
    assert.equal(await keepPhonePairSession(SERVER, 'synthetic-renewed-first'), true)
    await create().flush({ retryHeld: true })
    assert.deepEqual(sent.sort(), ['/sessions/sample/finalize', '/upload-summary', 'scan-a'].map(body => 'account-a ' + body + ' error omit'))
    assert.equal(store.rows.size, 2)
    assert.deepEqual(store.rows.get(legacy.id), legacy, 'unbound records stay untouched')
    assert.ok((await store.getAll()).some(row => row.destination?.subject === 'account-b'))
  } finally {
    forgetDestination()
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as unknown as Record<string, unknown>)[name]
    }
  }
})

// ── The queue a phone app installs ───────────────────────────────────────────────────────────────
// Keep this last in the file: a queue installs once in a process, and holdScanUpload hands it every refused scan after.

test('the installed queue sends what waits to the server the app has saved, as soon as something changes', async () => {
  // An Android app: its page is on https://localhost, and the Scan server is another origin, saved on the device.
  const db = fakeIndexedDB()
  const page = new EventTarget()
  const saved = new Map([[SCAN_SERVER_KEY, SERVER], [SHELL_SESSION_KEY, 'synthetic-original']])
  const network = { down: true, status: 200 }
  const sent: string[] = []
  const timers: Array<() => void> = []
  const stand: Record<string, unknown> = {
    indexedDB: db.factory,
    location: new URL('https://localhost/'),
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    // A page with no service worker: only the installed queue can hold a refused upload here.
    window: {},
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value) },
      removeItem: (key: string) => { saved.delete(key) },
    },
    addEventListener: page.addEventListener.bind(page),
    dispatchEvent: page.dispatchEvent.bind(page),
    setInterval: (work: () => void) => { timers.push(work); return 0 },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      if (network.down) throw new TypeError('Failed to fetch')
      if (request.url.endsWith('/authenticate/whoami?optional=1')) return Response.json({ sub: 'original' })
      sent.push(`${request.method} ${request.url}`)
      return new Response('{}', { status: network.status })
    },
  }
  const before = Object.keys(stand).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  try {
    network.down = false
    assert.equal((await primeDestination())?.subject, 'original')
    network.down = true
    installPageUploadQueue({ flush: true, notify: () => {} })
    const refusedForSignIn = async () => {
      const body = new FormData()
      body.append('metadata', '{}')
      assert.equal(await holdScanUpload(`${SERVER}/upload-scan`, body, 401, {}, () => {}), true)
    }
    const sendsAfter = async (why: string, change: () => void) => {
      assert.equal(db.rows().length, 1, `${why}: one upload waits`)
      sent.length = 0
      change()
      for (let i = 0; i < 200 && db.rows().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
      assert.deepEqual(sent, [`POST ${SERVER}/upload-scan`], why)
      assert.equal(db.rows().length, 0, why)
    }

    const offline = await fetch(`${SERVER}/upload-scan`, { method: 'POST', body: 'x' })
    assert.equal(offline.status, 202, 'the queue is in front of the page\'s fetch')
    network.down = false
    await sendsAfter('the network is back', () => { globalThis.dispatchEvent(new Event('online')) })

    await refusedForSignIn()
    await sendsAfter('the person is back from signing in', () => { globalThis.dispatchEvent(new Event(RETRY_HELD_EVENT)) })

    await refusedForSignIn()
    saved.set(SCAN_SERVER_KEY, 'https://other.example.test')
    await sendsAfter('its Scan server is set again', () => {
      saveServerAddress(SERVER)
      saved.set(SHELL_SESSION_KEY, 'synthetic-original')
    })

    // No event says this one: the minute's pass sees that the token is not the one that was refused.
    await refusedForSignIn()
    await sendsAfter('the app holds a new token', () => {
      saved.set(SHELL_SESSION_KEY, 'a-new-token')
      for (const tick of timers) tick()
    })
  } finally {
    forgetDestination()
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as unknown as Record<string, unknown>)[name]
    }
  }
})

test('an editor write a worker left behind, refused for its own token, does not hold this page\'s uploads back', async () => {
  const r = rig()
  // This page queues no editor write itself, but sends what a service worker queued in the same store.
  await r.store.put({ id: `${r.clock.now - 1}-world-w`, url: `${SERVER}/worlds/w1/edit`, method: 'POST', headers: [], attempts: 0, body: new TextEncoder().encode('the-edit').buffer as ArrayBuffer })
  await r.upload('the-scan')
  r.network.down = false
  r.network.refuse.set('the-edit', 401)
  await r.pass()
  assert.deepEqual(r.bodies(), ['the-edit'], 'the scan went')
})

// ── Camera frames an earlier build queued ────────────────────────────────────

/** A row as a build before this one stored it: the earliest ids name no kind. */
const queued = (id: string, path: string, method = 'POST'): QueuedRequest =>
  ({ id, url: `${SERVER}${path}`, method, headers: [], attempts: 0, body: new TextEncoder().encode(path).buffer as ArrayBuffer })

test("an earlier build's queued camera frames are deleted by the page, whatever worker is in charge, and counted", async () => {
  const store = memoryStore()
  const rows = [
    queued('1-aaa', '/sessions'),
    queued('2-bbb', '/sessions/s1/keyframes'),
    queued('3-session-ccc', '/sessions/s1/keyframes'),
    queued('4-session-ddd', '/sessions/s1/finalize'),
    queued('5-scan-eee', '/upload-scan'),
    queued('6-place-fff', '/projects/p1/spatial-frame', 'PUT'),
  ]
  for (const row of rows) await store.put(row)
  let asked = 0
  const before: number[] = []
  const deleted = await dropQueuedFrames(store, async () => { asked++; before.push(store.rows.size) })
  assert.equal(deleted, 2, 'the pictures, not the request that opened their session')
  assert.deepEqual([asked, before], [1, [rows.length]], 'the worker is asked to stop what it is sending, before the rows go')
  assert.deepEqual([...store.rows.keys()].sort(), ['4-session-ddd', '5-scan-eee', '6-place-fff'])
  assert.equal(await dropQueuedFrames(store, async () => { asked++ }), 0)
  assert.equal(asked, 1, 'and is not asked where there is none')
})

test('a worker that does not answer, or cannot be asked, keeps no frame', async () => {
  const store = memoryStore()
  await store.put(queued('1-aaa', '/sessions/s1/keyframes'))
  assert.equal(await dropQueuedFrames(store, async () => { throw new Error('no worker') }), 1)
  assert.equal(store.rows.size, 0)
})

test('a camera frame still in the queue is never sent by the page either', async () => {
  const r = rig()
  await r.store.put(queued(`${r.clock.now - 1}-aaa`, '/sessions/s1/keyframes'))
  await r.upload('the-scan')
  r.sent.length = 0
  r.network.down = false
  await r.pass()
  assert.deepEqual(r.sent.map((call) => new URL(call.url).pathname), ['/upload-scan'])
  assert.equal(r.store.rows.size, 0)
})

test('a write with a token in its address waits for a sign-in as any other does', async () => {
  const r = rig()
  await r.store.put(queued(`${r.clock.now - 1}-place-aaa`, '/projects/p1?token=abc', 'PUT'))
  r.network.down = false
  r.network.status = 401
  for (let i = 0; i < 8; i++) await r.pass()
  assert.equal(r.store.rows.size, 1, 'the server takes a token in an address for reading only, so the sign-in decides')
})
