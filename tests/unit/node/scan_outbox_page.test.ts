/**
 * The scan outbox in the page (src/capture/scan-outbox-page.ts): its IndexedDB store, the form one try sends, the
 * constants the page shares with the server, and what is on the phone when Apple's room screen opens. The queue itself is
 * tests/unit/node/scan_outbox.test.ts.
 *
 * The store is driven against a small IndexedDB stand-in that commits a transaction only when every request in it has
 * succeeded, as IndexedDB does, so a scan and its body are stored together or not at all.
 *
 * Run: npm run test:scan-outbox
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  forgetOutboxPictures,
  indexedDbOutboxStore,
  openScanOutbox,
  scanForm,
  scanServerAnswers,
  sendScan,
  destinationFetch,
  addBoundRoom,
} from '../../../src/capture/scan-outbox-page.ts'
import { createScanHost, type ScanHost } from '../../../src/ar/reanchor-host.ts'
import { exportToGLB } from '../../../src/export/gltf.ts'
import {
  OUTBOX_RETRY_MS,
  NO_SESSION,
  UPLOAD_KEY_HEADER,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_GLB_BYTES,
  UPLOAD_PATH,
  type ScanBody,
  type ScanOutboxRecord,
} from '../../../src/capture/scan-outbox.ts'
import { forgetFramesFromBeforeLaunch } from '../../../src/capture/held-frames.ts'
import { appLaunch } from '../../../src/shared/app-launch.ts'
import { primeDestination, forgetDestination } from '../../../src/shared/scan-destination.ts'
import { SCAN_OUTBOX_DB_NAME } from '../../../src/shared/storage-keys.ts'
import { FakeIndexedDB } from './support/fake-indexeddb.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

// ── A stand-in for IndexedDB ──────────────────────────────────────────────────────────────────────

type Store = Map<string, unknown>

/** IndexedDB's rules the store relies on: a request runs in a later task, `add` refuses a key that is there, and a transaction commits all of its writes or none. */
function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Store>>()
  const keyPaths = new Map<string, string>()
  const opened: Array<{ name: string; version: number }> = []
  const factory = {
    open(name: string, version: number) {
      opened.push({ name, version })
      const req: { result?: unknown; error?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {}
      setTimeout(() => {
        let stores = databases.get(name)
        const fresh = stores === undefined
        stores ??= new Map()
        databases.set(name, stores)
        const db = {
          objectStoreNames: { contains: (store: string) => stores.has(store) },
          createObjectStore: (store: string, options: { keyPath: string }) => {
            stores.set(store, new Map())
            keyPaths.set(`${name}/${store}`, options.keyPath)
          },
          close: () => {},
          transaction: (names: string | string[], mode: 'readonly' | 'readwrite') => transaction(stores, names, mode),
        }
        req.result = db
        if (fresh) req.onupgradeneeded?.()
        req.onsuccess?.()
      }, 0)
      return req
    },
  }

  function transaction(stores: Map<string, Store>, names: string | string[], mode: 'readonly' | 'readwrite') {
    const list = Array.isArray(names) ? names : [names]
    const staged = new Map<string, Store>(list.map((name) => [name, new Map(stores.get(name)!)]))
    const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error?: unknown; abort: () => void; objectStore: (name: string) => unknown } = {
      abort: () => abort(new DOMException('Transaction aborted', 'AbortError')),
      objectStore: (name: string) => objectStore(name),
    }
    let outstanding = 0
    let dead = false
    const finishIfDone = () => {
      if (dead || outstanding > 0) return
      if (mode === 'readwrite') for (const name of list) stores.set(name, staged.get(name)!)
      tx.oncomplete?.()
    }
    const abort = (error: unknown) => {
      if (dead) return
      dead = true
      tx.error = error
      tx.onerror?.()
      tx.onabort?.()
    }
    function objectStore(name: string) {
      const store = staged.get(name)
      if (!store) throw new Error(`no store ${name} in this transaction`)
      const keyPath = keyPaths.get(`${SCAN_OUTBOX_DB_NAME}/${name}`) ?? 'localId'
      const request = (work: () => unknown) => {
        outstanding += 1
        const req: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {}
        setTimeout(() => {
          if (dead) return
          try {
            req.result = work()
            req.onsuccess?.()
            outstanding -= 1
            finishIfDone()
          } catch (error) {
            req.error = error
            req.onerror?.()
            abort(error)
          }
        }, 0)
        return req
      }
      return {
        add: (value: Record<string, unknown>) => {
          // IndexedDB clones synchronously, before it can return a request.
          const copy = structuredClone(value)
          return request(() => {
            const key = String(copy[keyPath])
            if (store.has(key)) throw new Error('ConstraintError')
            store.set(key, copy)
            return key
          })
        },
        put: (value: Record<string, unknown>) => request(() => {
          const key = String(value[keyPath])
          store.set(key, structuredClone(value))
          return key
        }),
        get: (key: string) => request(() => (store.has(key) ? structuredClone(store.get(key)) : undefined)),
        getAll: () => request(() => [...store.values()].map((value) => structuredClone(value))),
        delete: (key: string) => request(() => {
          store.delete(key)
          return undefined
        }),
      }
    }
    return tx
  }

  return { factory: factory as unknown as IDBFactory, databases, opened }
}

const sampleRecord = (localId: string, overrides: Partial<ScanOutboxRecord> = {}): ScanOutboxRecord => ({
  localId,
  filename: `${localId}.glb`,
  createdAt: 1000,
  updatedAt: 1000,
  sizeBytes: 3,
  objectIds: ['obj-1'],
  scanKey: 'entry-1',
  autoSaved: false,
  uploadKey: `no-session:${localId}`,
  state: 'local',
  attempts: 0,
  nextAttemptAt: 0,
  reason: null,
  serverFilename: null,
  syncedAt: null,
  ...overrides,
})

const sampleBody = (): ScanBody => ({
  glb: new Uint8Array([103, 108, 84, 70]),
  metadata: '{"scanName":"room-scan"}',
  roomPlan: '{"surfaces":[]}',
  crops: [{ objectId: 'obj-1', jpeg: new Uint8Array([255, 216]) }],
})

// ── The store ─────────────────────────────────────────────────────────────────────────────────────

test('the outbox is one database, under the name it has, opened at version 1, with a row store and a body store', async () => {
  const idb = fakeIndexedDb()
  const store = indexedDbOutboxStore(idb.factory)
  await store.list()
  assert.equal(SCAN_OUTBOX_DB_NAME, 'companion-scan-outbox')
  assert.deepEqual(idb.opened, [{ name: 'companion-scan-outbox', version: 1 }])
  assert.deepEqual([...idb.databases.get('companion-scan-outbox')!.keys()].sort(), ['bodies', 'scans'])
})

test('a scan and its body are stored together: a row is listed, and its body comes back whole', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  const [listed] = await store.list()
  assert.equal(listed!.localId, 'scan-1')
  const body = await store.body('scan-1')
  assert.deepEqual([...body!.glb], [103, 108, 84, 70])
  assert.equal(body!.metadata, '{"scanName":"room-scan"}')
  assert.equal(body!.roomPlan, '{"surfaces":[]}')
  assert.equal(body!.crops[0]!.objectId, 'obj-1')
  assert.equal('localId' in body!, false, 'the body is returned as the queue wrote it')
})

test('a scan is never overwritten: a second add under the same id is refused, and the first is kept', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  await assert.rejects(store.add(sampleRecord('scan-1', { filename: 'other.glb' }), { ...sampleBody(), metadata: 'other' }))
  const [listed] = await store.list()
  assert.equal(listed!.filename, 'scan-1.glb')
  assert.equal((await store.body('scan-1'))!.metadata, '{"scanName":"room-scan"}')
})

test('a refused add leaves neither the row nor the body behind', async () => {
  const idb = fakeIndexedDb()
  const store = indexedDbOutboxStore(idb.factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  await assert.rejects(store.add(sampleRecord('scan-1'), sampleBody()))
  assert.equal((await store.list()).length, 1)
  await store.add(sampleRecord('scan-2'), sampleBody())
  assert.deepEqual((await store.list()).map((r) => r.localId).sort(), ['scan-1', 'scan-2'])
})

test('a save takes the place of the copy held of its walk in one transaction, and a refused one leaves that copy', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('held'), sampleBody())
  await store.add(sampleRecord('other'), sampleBody())
  await assert.rejects(store.add(sampleRecord('other'), sampleBody(), 'held'))
  assert.deepEqual((await store.list()).map((r) => r.localId), ['held', 'other'])
  assert.deepEqual(await store.body('held'), sampleBody())
  await store.add(sampleRecord('saved'), sampleBody(), 'held')
  assert.deepEqual((await store.list()).map((r) => r.localId), ['other', 'saved'])
  assert.equal(await store.body('held'), null)
})

test('a synchronous model clone failure rolls back the pending row and permits a retry under the same id', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  const record = sampleRecord('interrupted')
  const glb = new Uint8Array(4)
  structuredClone(glb.buffer, { transfer: [glb.buffer] })
  await assert.rejects(store.add(record, { ...sampleBody(), glb }), { name: 'DataCloneError' })
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.body(record.localId), null)
  await store.add(record, sampleBody())
  assert.deepEqual(await store.list(), [record])
  assert.deepEqual(await store.body(record.localId), sampleBody())
})

test('a body can be dropped once the server holds the scan, and the row stays', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  await store.put(sampleRecord('scan-1', { state: 'synced', serverFilename: 'server-1.glb', syncedAt: 2000 }))
  await store.dropBody('scan-1')
  assert.equal(await store.body('scan-1'), null)
  const [listed] = await store.list()
  assert.equal(listed!.state, 'synced')
  assert.equal(listed!.serverFilename, 'server-1.glb')
})

test('remove takes the row and its body together', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  await store.remove('scan-1')
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.body('scan-1'), null)
})

test('the row is written as it is changed, so the state a page last wrote is the state the next page reads', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('scan-1'), sampleBody())
  await store.put(sampleRecord('scan-1', { state: 'failed', reason: 'the server refused it (400)', attempts: 0 }))
  const [listed] = await store.list()
  assert.equal(listed!.state, 'failed')
  assert.equal(listed!.reason, 'the server refused it (400)')
})

test('the object photos an earlier run kept go, its scans stay whole otherwise, and what this run keeps is left alone', async () => {
  const store = indexedDbOutboxStore(fakeIndexedDb().factory)
  await store.add(sampleRecord('before', { run: 'run-1' }), sampleBody())
  await store.add(sampleRecord('older-build'), sampleBody())
  await store.add(sampleRecord('now', { run: 'run-2' }), sampleBody())
  const rows = await store.list()
  assert.equal(await forgetOutboxPictures('run-2', store), 2)
  for (const id of ['before', 'older-build']) assert.deepEqual(await store.body(id), { ...sampleBody(), crops: [] }, id)
  assert.deepEqual(await store.body('now'), sampleBody())
  assert.deepEqual(await store.list(), rows, 'no row is written: the page that sends them keeps the rows')
  assert.equal(await forgetOutboxPictures('run-2', store), 0, 'and a second pass finds nothing')
})

test('an app that never kept a scan is not given an outbox to look through', async (t) => {
  const databases: Array<{ name: string }> = []
  Object.defineProperty(globalThis, 'indexedDB', { value: { databases: async () => databases }, configurable: true })
  t.after(() => { Reflect.deleteProperty(globalThis, 'indexedDB') })
  let listed = 0
  const store = { list: async () => { listed += 1; return [] }, dropCrops: async () => false }
  assert.equal(await forgetOutboxPictures('run-2', store), 0)
  assert.equal(listed, 0)
  databases.push({ name: 'companion-scan-outbox' })
  await forgetOutboxPictures('run-2', store)
  assert.equal(listed, 1, 'one that did is looked through')
})

test('the app opened again deletes the object photos of a scan that waited, and sends the scan without them', async (t) => {
  const idb = new FakeIndexedDB()
  const server = 'https://home.example'
  const destination = { server, subject: null }
  idb.seed(SCAN_OUTBOX_DB_NAME, 1, [
    { name: 'scans', keyPath: 'localId', rows: [{ ...sampleRecord('scan-1', { destination, run: 'run-before' }) }] },
    { name: 'bodies', keyPath: 'localId', rows: [{ ...sampleBody(), localId: 'scan-1' }] },
  ])
  const storage = () => {
    const data = new Map<string, string>()
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
  }
  const page: Record<string, unknown> = {
    indexedDB: idb.factory,
    localStorage: storage(),
    sessionStorage: storage(),
    location: new URL(server),
    addEventListener: () => {},
    setInterval: () => 0,
    fetch: async (input: unknown) => String(input).endsWith('/authenticate/status') ? Response.json({ enabled: false }) : new Response(null, { status: 404 }),
  }
  const before = Object.keys(page).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(page)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => {
    forgetDestination()
    for (const [name, was] of before) {
      if (was) Object.defineProperty(globalThis, name, was)
      else delete (globalThis as Record<string, unknown>)[name]
    }
  })
  // As the scanner's page starts (src/main.ts).
  assert.equal((await appLaunch()).opened, true)
  await forgetFramesFromBeforeLaunch()
  assert.deepEqual(idb.rows(SCAN_OUTBOX_DB_NAME, 'bodies').map(({ crops }) => crops), [[]], 'the phone holds none')

  const forms: FormData[] = []
  const stored = Promise.withResolvers<string>()
  // A page opens one outbox and keeps it, and another test of this file needs one of its own.
  const opened = await import(`../../../src/capture/scan-outbox-page.ts?${'opened-again'}`) as typeof import('../../../src/capture/scan-outbox-page.ts')
  await opened.openScanOutbox({
    fetch: (async (_input: unknown, init?: RequestInit) => {
      if (!(init?.body instanceof FormData)) return new Response(null, { status: 200 })
      forms.push(init.body)
      return Response.json({ filename: 'server-1.glb' })
    }) as typeof fetch,
    notify: () => {},
    synced: (filename) => stored.resolve(filename),
  })
  assert.equal(await stored.promise, 'server-1.glb')
  assert.deepEqual(forms.map((form) => [...form.keys()]), [['file', 'metadata', 'roomPlan']])
})

// ── The upload ────────────────────────────────────────────────────────────────────────────────────

test('one try is a multipart body with the GLB, the sidecar, the RoomPlan room and each crop, as the server reads them', () => {
  const form = scanForm(sampleBody(), 'room-scan-2026.glb')
  const file = form.get('file') as File
  assert.equal(file.name, 'room-scan-2026.glb')
  assert.equal(file.type, 'model/gltf-binary')
  assert.equal(form.get('metadata'), '{"scanName":"room-scan"}')
  assert.equal(form.get('roomPlan'), '{"surfaces":[]}')
  const crop = form.get('crop:obj-1') as File
  assert.equal(crop.name, 'obj-1.jpg')
  assert.equal(crop.type, 'image/jpeg')
})

test('a scan with no RoomPlan room has no roomPlan part', () => {
  const form = scanForm({ ...sampleBody(), roomPlan: null, crops: [] }, 'room-scan.glb')
  assert.equal(form.has('roomPlan'), false)
  assert.equal(form.has('metadata'), true)
})

test('a try is a POST to the upload route, named with its key, and it is not a write the worker may queue', async () => {
  const sent: Array<{ url: string; init: RequestInit }> = []
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  await sendScan(send, sampleBody(), 'room-scan.glb', 'sess-abc:scan-1')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.url, UPLOAD_PATH)
  assert.equal(sent[0]!.init.method, 'POST')
  const headers = sent[0]!.init.headers as Record<string, string>
  assert.equal(headers[UPLOAD_KEY_HEADER], 'sess-abc:scan-1')
  assert.equal(headers['X-Companion-No-Queue'], undefined, 'a page with no worker sends no worker header')
  assert.ok(sent[0]!.init.signal, 'a try that never answers ends')
})

test('Finish refuses redirects and preserves the slow-upload action without estimating progress', async () => {
  const progress: number[][] = []
  const send: typeof fetch = async (_, init) => {
    assert.equal(init?.redirect, 'error')
    assert.ok(init?.signal)
    return Response.json({ filename: 'saved.glb' })
  }
  const response = await sendScan(send, sampleBody(), 'room.glb', 'key', (...bytes) => progress.push(bytes))
  assert.deepEqual(await response.json(), { filename: 'saved.glb' })
  const size = sampleBody().glb.byteLength
  assert.deepEqual(progress, [[0, 0], [size, size]])
  const failed = await sendScan(async () => new Response(null, { status: 500 }), sampleBody(), 'room.glb', 'key')
  assert.equal(failed.status, 500)
  await assert.rejects(sendScan(async () => { throw new Error('offline') }, sampleBody(), 'room.glb', 'key'))
})

test('a try is given up when the outbox stops it', async () => {
  const stop = new AbortController()
  let signal: AbortSignal | null | undefined
  const send: typeof fetch = async (_, init) => {
    signal = init?.signal
    return Response.json({ filename: 'saved.glb' })
  }
  await sendScan(send, sampleBody(), 'room.glb', 'key', undefined, stop.signal)
  assert.equal(signal?.aborted, false)
  stop.abort()
  assert.equal(signal?.aborted, true)
})

test('only a matching destination can send a walk or add its room, including after a logout between GET and PUT', async () => {
  const before = globalThis.fetch
  const doc = globalThis as unknown as { location?: URL }
  const server = 'https://home.example'
  let subject: string | null = 'étage / 2'
  doc.location = new URL(server)
  globalThis.fetch = async input => {
    if (String(input).endsWith('/authenticate/status')) return Response.json({ enabled: false })
    return subject === null ? new Response(null, { status: 404 }) : Response.json({ sub: subject })
  }
  try {
    const writes: string[] = []
    const send: typeof fetch = async (url, init) => {
      assert.equal(new URL(String(url)).origin, server)
      assert.equal(init?.redirect, 'error')
      writes.push(new Headers(init?.headers).get('X-Scan-Owner')!)
      return Response.json({})
    }
    for (const [sub, header] of [['étage / 2', '%C3%A9tage%20%2F%202'], ['none', '%6Eone'], [null, 'none']] as const) {
      subject = sub
      const target = await primeDestination()
      assert.ok(target)
      await sendScan(destinationFetch(send, target), sampleBody(), 'room.glb', 'key')
      assert.equal(writes.at(-1), header)
      assert.equal((await destinationFetch(send, target)('https://other.example/upload-scan')).status, 403)
      forgetDestination()
      assert.equal((await destinationFetch(send, target)('/upload-scan')).status, 403)
    }
    assert.equal(writes.length, 3)
    subject = 'original'
    const target = await primeDestination()
    assert.ok(target)
    const calls: string[] = []
    await addBoundRoom(async (_, init) => {
      calls.push(init?.method ?? 'GET')
      assert.equal(new Headers(init?.headers).get('X-Scan-Owner'), 'original')
      subject = 'another'
      return Response.json({ projectId: 'home', areas: [], updatedAt: 1 })
    }, target, { projectId: 'home', area: { name: 'Study', kind: 'room', areaId: 'area-study', parentAreaId: null } })
    assert.deepEqual(calls, ['GET'])
  } finally {
    globalThis.fetch = before
    forgetDestination()
    delete doc.location
  }
})

// ── The constants the page shares with the server ─────────────────────────────────────────────────

test('the upload header and key length are the server\'s: server/scan_upload_replay.ts and the contract fixture', () => {
  const replay = read('server/scan_upload_replay.ts')
  assert.match(replay, /export const UPLOAD_KEY_HEADER = 'Idempotency-Key'/)
  assert.equal(UPLOAD_KEY_HEADER, 'Idempotency-Key')
  const limits = JSON.parse(read('tests/fixtures/scan-contract/limits.json')) as {
    uploadKeyHeader: string
    uploadKeyMaxChars: number
    uploadScanMaxBytes: number
    uploadScanMaxGlbBytes: number
  }
  assert.equal(limits.uploadKeyHeader, UPLOAD_KEY_HEADER)
  assert.equal(limits.uploadScanMaxBytes, UPLOAD_MAX_BYTES)
  assert.equal(limits.uploadScanMaxGlbBytes, UPLOAD_MAX_GLB_BYTES, 'the client keeps its GLB at or under the cap the server states')
  assert.equal(NO_SESSION, 'no-session', 'the key part the contract names for a scan with no session')
})

test('the server reads the key header across origins: the shell\'s preflight is allowed to send it', () => {
  const server = read('server/main.ts')
  assert.match(server, /allowHeaders: \['Content-Type', 'Authorization', 'MCP-Protocol-Version', 'Idempotency-Key', 'X-Scan-Owner'\]/)
})

// ── Where the outbox is wired ─────────────────────────────────────────────────────────────────────

test('the page keeps the fetch from before the page queue, and only the writer page with a Scan server opens the outbox', () => {
  const main = read('src/main.ts')
  const scanFetch = main.indexOf('const scanFetch = globalThis.fetch.bind(globalThis)')
  const pageQueue = main.indexOf('installPageUploadQueue({ flush: !readOnlyScanner')
  assert.ok(scanFetch > 0, 'the outbox takes the fetch the page had')
  assert.ok(scanFetch < pageQueue, 'before the page queue is put in front of it, so a native shell\'s queue never holds a scan')
  assert.match(main, /const openOutbox = \(\): void => \{\n\s*if \(outboxOpening \|\| readOnlyScanner \|\| appHasNoServer\(\)\) return\n\s*outboxOpening = true\n\s*const opening = openScanOutbox\(\{\n\s*fetch: scanFetch,\n(?:\s*\/\/.*\n)*\s*notify: \(notice\) => \{\n\s*showQueueNotice\(notice\)\n\s*if \(finishSending && notice\.type === 'offline-queue-failed'\) finishSending\.notKept = true\n\s*else sayOutboxNews\(notice\)\n\s*\},\n\s*synced: \(filename, objectIds, sync\) => \{\n\s*announceScanUploaded\(filename, objectIds\)\n\s*if \(sync\) showToast\(document, syncNews\(sync\)\)\n\s*void clearWalks\(\)\n\s*\},\n\s*withdrawn: \(row\) => \{ void clearWalks\(\{ deleted: row \}\) \},\n\s*\}\)\.then\(\(outbox\) => \{\n\s*if \(!outbox\) return\n\s*mountScanOutbox\(outbox, openOutboxPage\)/)
  // At boot and when a phone app connects its first server: that does not load the page again.
  assert.match(main, /\n  openOutbox\(\)\n(?:\s*\/\/.*\n)*\s*globalThis\.addEventListener\(SCAN_SERVER_CHANGE_EVENT, openOutbox\)/)
  // Home's first read waits for it, so a room that is only on this phone is there when a save's reload opens it.
  assert.match(main, /outboxOpened = Promise\.race\(\[opening, /)
  assert.match(main, /waitingRooms: async \(\) => \{\n\s*await outboxOpened\n\s*return waitingRooms\(\)\n/)
  // Home's Waiting to send is the outbox's: read again whenever a row changes (src/ui/fp/home-screen.ts).
  assert.match(main, /scanOutbox = outbox\n\s*outbox\.subscribe\(\(\) => \{ void homeScreen\?\.refresh\(\) \}\)/)
})

test('the page asks the browser to keep its storage when it keeps a scan, not when it opens', () => {
  const source = read('src/capture/scan-outbox-page.ts')
  assert.equal((source.match(/navigator\.storage\?\.persist/g) ?? []).length, 1, 'one request, made where a scan is added')
  assert.match(source, /function askingForPersistence\(store: ScanOutboxStore\): ScanOutboxStore \{[\s\S]*?add: \(record, body, replaces\) => \{\n\s*if \(!asked\) \{/)
})

test('the button counts the scans the server does not hold, and opens Scans on this phone (A17f, wave 29 0009)', () => {
  const ui = read('src/ui/scan-outbox-ui.ts')
  assert.match(ui, /const notSent = \(rows: ScanOutboxRecord\[\]\): ScanOutboxRecord\[\] => rows\.filter\(\(row\) => row\.state !== 'synced'\)/)
  assert.match(ui, /button\.addEventListener\('click', \(\) => open\(\)\)/)
  // The list itself, its rows and Delete's question are the page's (src/ui/fp/scans-on-phone.ts, footprint_finish.test.ts).
  assert.doesNotMatch(ui, /openShellDialog|askSheet/)
})

test('the export keeps the scan in the outbox when there is one, and keeps the one upload it had otherwise', () => {
  const gltf = read('src/export/gltf.ts')
  const outbox = gltf.indexOf('const outbox = scanOutboxForCapture()')
  const legacy = gltf.indexOf("await destinationFetch(data.walkUpload.send, target)(url")
  assert.match(gltf, /if \(data\.walkUpload && \(!target \|\| !await verifyDestination\(target\)\)\) return \{ outcome: 'failed' \}/)
  assert.ok(outbox > 0 && legacy > outbox, 'the outbox is asked first; the direct upload is the fallback')
  assert.match(gltf, /scanKey: scanEntry\?\.scanId \?\? null/)
  assert.match(gltf, /\.\.\.\(data\.walk \? \{ walk: data\.walk \} : \{\}\)/)
  // Every export of the walk brings its new room, an autosave made after a save that kept nothing included.
  assert.match(gltf, /\.\.\.\(scanEntry\?\.projectId && scanEntry\.newArea \? \{ newRoom: \{ projectId: scanEntry\.projectId, area: scanEntry\.newArea \} \} : \{\}\)/)
  assert.match(gltf, /if \(kept\.outcome === 'queued' && kept\.heldForSignIn\) return \{ outcome: 'queued-offline', keptOnDevice: true, heldForSignIn: true \}/)
  assert.match(gltf, /if \(kept\.outcome === 'queued'\) return \{ outcome: 'queued-offline', keptOnDevice: true \}/)
})

test('the server is there when its health check is answered, a sign-in in front of it included; a proxy\'s 404 or 5xx is not it', async () => {
  const asked: Array<{ url: string; init?: RequestInit }> = []
  const answering = (status: number) => (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), init })
    return new Response(null, { status })
  }) as typeof fetch
  for (const status of [200, 401, 403]) assert.equal(await scanServerAnswers(answering(status)), true, String(status))
  for (const status of [404, 500, 502, 503, 530]) assert.equal(await scanServerAnswers(answering(status)), false, String(status))
  assert.equal(await scanServerAnswers((async () => { throw new TypeError('Failed to fetch') }) as typeof fetch), false)
  assert.ok(asked.every(({ url, init }) => url.endsWith('/health') && init?.cache === 'no-store' && init.signal instanceof AbortSignal))
  // Asked with the fetch the scan is sent with, so it meets the same sign-in and the same network.
  assert.match(read('src/capture/scan-outbox-page.ts'), /serverAnswers: \(\) => scanServerAnswers\(options\.fetch\),/)
})

test('what waits is tried every 15 s, since a phone with a VPN up is never told it is back online', () => {
  assert.equal(OUTBOX_RETRY_MS, 15_000)
  assert.match(read('src/capture/scan-outbox-page.ts'), /setInterval\(sendDue\('timer'\), OUTBOX_RETRY_MS\)/)
})

test('the outbox sends a scan held for a sign-in at once when the person is back from signing in, as the page queue does', () => {
  assert.match(read('src/capture/scan-outbox-page.ts'), /globalThis\.addEventListener\?\.\(RETRY_HELD_EVENT, sendDue\('retry'\)\)/)
})

test('the scanner\'s button for the list is in the page, and is hidden until there is a scan to show', () => {
  const html = read('index.html')
  assert.match(html, /<button type="button" id="scan-outbox-btn" class="ci-inline-btn" hidden><\/button>/)
  assert.match(read('src/main.ts'), /mountScanOutbox\(outbox, openOutboxPage\)/)
})

// ── Save room with Apple's room screen ────────────────────────────────────────────────────────────

/** The page's own code (src/main.ts) for Save room, its types erased. `page` is what it reads and writes of the page. */
function saveRoomOver(page: object) {
  const main = read('src/main.ts')
  const block = (from: string, end: string): string => main.slice(main.indexOf(from), main.indexOf(end, main.indexOf(from)) + end.length)
  const source = stripTypeScriptTypes([
    block('  const makeScanHost = ', '\n  })\n'), block('  async function captureRoomForScan(', '\n  }\n'), block('  async function showOutcome(', '\n  }\n'),
  ].join(''))
  return new Function('page', `with (page) { ${source}\nreturn { makeScanHost, captureRoomForScan, showOutcome } }`)(page) as {
    makeScanHost(): ScanHost
    captureRoomForScan(): Promise<void>
    showOutcome(end: object, outcome: string): Promise<void>
  }
}

test('the whole walk is on this phone before Apple\'s room screen opens, and the save with the room takes its place', async (t) => {
  const { factory } = fakeIndexedDb()
  Object.defineProperty(globalThis, 'indexedDB', { value: factory, configurable: true })
  // The GLB writer reads its blobs with it.
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
    result: ArrayBuffer | null = null
    onloadend?: () => void
    readAsArrayBuffer(blob: Blob): void { void blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onloadend?.() }) }
  } })
  t.after(() => { for (const name of ['indexedDB', 'FileReader']) Reflect.deleteProperty(globalThis, name) })
  // The outbox's timer would outlive the test.
  t.mock.method(globalThis, 'setInterval', () => 0)
  t.mock.method(console, 'log', () => {})
  const sent: string[] = []
  const send: typeof fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 503 }) }
  await openScanOutbox({ fetch: send, notify: () => {}, synced: () => {} })
  const phone = indexedDbOutboxStore(factory)
  const onPhone = async () => Promise.all((await phone.list()).map(async ({ localId }) => {
    const { metadata, roomPlan } = (await phone.body(localId))!
    const { pointCount, poseCount } = JSON.parse(metadata) as { pointCount: number; poseCount: number }
    return { pointCount, poseCount, room: roomPlan !== null }
  }))

  /** What was on this phone each time Apple's screen opened. */
  const atRoom: unknown[] = []
  /** How often a walk was marked as ended, so that the next start does not take it up again as one cut short. */
  let ended = 0
  class NativeARProvider {
    canCaptureRoom(): boolean { return true }
    async captureRoom() {
      atRoom.push(await onPhone())
      return { outcome: 'kept', dropped: 0, room: { version: 1, source: 'roomplan', frame: 'scan', walls: [], doors: [], windows: [], openings: [], floors: [], objects: [] } }
    }
  }
  const page = {
    store: { sessionId: 'sess-abc', arRunId: 'run-1', detections: new Map(), currentRunDetections: () => new Map(), serverSessionOfThisRun: null, saveSnapshot: async () => true },
    pointCloud: { count: 3, toFloat32Array: () => Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), boundingBox: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }), estimateFloorY: () => 0 },
    poseHistory: [{ position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }],
    ensureSessionScanEntry: async () => ({ scanId: 'entry-1' }), walkDestination: null, scanFetch: send,
    createScanHost, exportToGLB, withoutAutosave: <T>(work: () => Promise<T>) => work(), appHasNoServer: () => false, androidMode: () => null,
    geoSession: { exportFields: () => ({}) }, geoTracker: { snapshot: () => null }, addressAnswer: () => ({}), currentQualitySummary: () => undefined, scanFrameEpochs: { snapshot: () => undefined },
    lidarCloud: undefined, finishUploadProgress: undefined, resetScanner: () => {}, captureInFlight: false, unread: 0, endingScan: true, nativeActive: true,
    NativeARProvider, provider: new NativeARProvider(), canOutlineRoom: () => true, roomModelWanted: () => true, roomPlanSurfaceCount: () => 0, followRoomScene: () => {}, sceneObjects: null,
    overlay: { setStatus: () => {} }, locationWatch: { end: () => {} }, autoCapture: { paused: false }, clipRecorder: null, setPersonCaptureUI: () => {}, END_SCAN_CAPTURE_WAIT_MS: 0,
    markScanEnded: () => { ended++ }, arStopped: false, keptBeforeRoom: null, keptTitle: null, savedScanNeedsSignIn: false, roomForUpload: null, roomOutline: undefined as { outcome: string } | undefined,
  }
  const { makeScanHost, captureRoomForScan } = saveRoomOver(page)
  await captureRoomForScan()
  assert.deepEqual(atRoom, [[{ pointCount: 3, poseCount: 1, room: false }]])
  assert.deepEqual(sent, [], 'nothing is sent while the walk waits for its room')
  assert.equal(ended, 1, 'an app that ends here has saved the walk')
  assert.equal(await makeScanHost().finishScan(), 'queued')
  assert.deepEqual(await onPhone(), [{ pointCount: 3, poseCount: 1, room: true }])

  // A phone with no space left: the scan goes on to its save, and Apple's screen does not open.
  factory.open = () => { throw new DOMException('Out of space', 'QuotaExceededError') }
  await captureRoomForScan()
  assert.equal(atRoom.length, 1)
  assert.equal(page.roomOutline?.outcome, 'unavailable')
  assert.equal(ended, 1, 'a walk that was not kept is still under way')

  // With no Scan server the walk is a model on this phone, and the one with the room takes its place.
  const models: string[] = []
  const offline = saveRoomOver(Object.assign(page, {
    appHasNoServer: () => true, canKeepModels: () => true, localRoomIsPartial: () => false, keptModelPrefix: () => 'room-scan', savedPartialRoom: false,
    keepModel: async (_: ArrayBuffer, name: string, room: unknown) => { models.push(room ? 'with the room' : name) },
    deleteKeptModel: async (name: string) => { models.splice(models.indexOf(name), 1) },
    keptBeforeRoom: null, keptTitle: null, roomForUpload: null, provider: { __proto__: NativeARProvider.prototype, captureRoom: async () => { atRoom.push([...models]); return { outcome: 'cancelled' } } },
  }))
  await offline.captureRoomForScan()
  assert.deepEqual(atRoom[1], models)
  assert.equal(models.length, 1)
  page.roomForUpload = {} as never
  assert.equal(await offline.makeScanHost().finishScan(), 'kept')
  assert.deepEqual(models, ['with the room'])
})

test('a save that fails after Apple\'s room screen sends the walk this phone kept before it, and says nothing is lost', async () => {
  const told: string[] = []
  const row = { filename: 'kept.glb' }
  const page = {
    walkOutboxRow: async () => row, keptBeforeRoom: 'kept.glb' as string | null, appHasNoServer: () => false, savedPartialRoom: false,
    closeWalk: () => { told.push('walk ended') }, sendAgain: (_: object, sent: object) => { told.push(sent === row ? 'sent again' : 'another scan') },
    rememberSave: () => {}, roomToOpen: () => null,
  }
  const { showOutcome } = saveRoomOver(page)
  const end = { sheet: { ended: ({ kind }: { kind: string }) => { told.push(kind) } }, name: 'Kitchen', server: 'Home' }
  await showOutcome(end, 'failed')
  assert.deepEqual(told.splice(0), ['walk ended', 'sent again'])
  page.appHasNoServer = () => true
  page.walkOutboxRow = async () => null as never
  await showOutcome(end, 'failed')
  assert.deepEqual(told.splice(0), ['walk ended', 'kept-model'])
  page.keptBeforeRoom = null
  await showOutcome(end, 'failed')
  assert.deepEqual(told, ['no-copy'], 'with nothing kept the walk stays open')
})
