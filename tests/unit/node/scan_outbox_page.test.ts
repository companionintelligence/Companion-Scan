/**
 * The scan outbox in the page (src/capture/scan-outbox-page.ts): its IndexedDB store, the form one try sends, and the
 * constants the page shares with the server. The queue itself is tests/unit/node/scan_outbox.test.ts.
 *
 * The store is driven against a small IndexedDB stand-in that commits a transaction only when every request in it has
 * succeeded, as IndexedDB does, so a scan and its body are stored together or not at all.
 *
 * Run: npm run test:scan-outbox
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  indexedDbOutboxStore,
  scanForm,
  scanServerAnswers,
  sendScan,
  sendScanWithProgress,
  type ProgressRequest,
} from '../../../src/capture/scan-outbox-page.ts'
import {
  OUTBOX_RETRY_MS,
  NO_SESSION,
  UPLOAD_KEY_HEADER,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_GLB_BYTES,
  UPLOAD_PATH,
  UPLOAD_TIMEOUT_MS,
  type ScanBody,
  type ScanOutboxRecord,
} from '../../../src/capture/scan-outbox.ts'
import { SCAN_OUTBOX_DB_NAME } from '../../../src/shared/storage-keys.ts'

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
    const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error?: unknown; objectStore: (name: string) => unknown } = {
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
        add: (value: Record<string, unknown>) => request(() => {
          const key = String(value[keyPath])
          if (store.has(key)) throw new Error('ConstraintError')
          store.set(key, structuredClone(value))
          return key
        }),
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

/** An XMLHttpRequest stand-in that keeps what it was asked to send and answers as the test says. */
class FakeRequest implements ProgressRequest {
  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: FormData | null = null
  timeout = 0
  responseType: XMLHttpRequestResponseType = ''
  status = 0
  statusText = ''
  response: unknown = null
  private responseHeaders = ''
  private listeners = new Map<string, Array<() => void>>()
  private progress: Array<(event: { loaded: number; total: number; lengthComputable: boolean }) => void> = []
  readonly upload = { addEventListener: (_type: 'progress', listener: (event: { loaded: number; total: number; lengthComputable: boolean }) => void) => { this.progress.push(listener) } }
  open(method: string, url: string): void { this.method = method; this.url = url }
  setRequestHeader(name: string, value: string): void { this.headers[name] = value }
  send(body: FormData): void { this.body = body }
  getAllResponseHeaders(): string { return this.responseHeaders }
  addEventListener(type: string, listener: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]) }
  sent(loaded: number, total: number): void { for (const listener of this.progress) listener({ loaded, total, lengthComputable: true }) }
  answer(status: number, body: string, headers = 'content-type: application/json\r\n'): void {
    this.status = status
    this.statusText = status === 200 ? 'OK' : 'Error'
    this.response = new TextEncoder().encode(body).buffer
    this.responseHeaders = headers
    for (const listener of this.listeners.get('load') ?? []) listener()
  }
  fail(type: 'error' | 'timeout'): void { for (const listener of this.listeners.get(type) ?? []) listener() }
}

test('Finish\'s send is the same request as the fetch it stands in for, and reports its bytes (wave 29, 0009)', async () => {
  const fetched: Array<{ url: string; init: RequestInit }> = []
  const send = (async (url: string, init: RequestInit) => {
    fetched.push({ url, init })
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  await sendScan(send, sampleBody(), 'room-scan.glb', 'sess-abc:scan-1')
  const xhr = new FakeRequest()
  const progress: Array<[number, number]> = []
  const answer = sendScanWithProgress(sampleBody(), 'room-scan.glb', 'sess-abc:scan-1', (sent, total) => progress.push([sent, total]), () => xhr)
  assert.equal(xhr.method, fetched[0]!.init.method)
  assert.equal(xhr.url, fetched[0]!.url)
  assert.deepEqual(xhr.headers, fetched[0]!.init.headers, 'the same headers: the upload key, and the worker header where there is a worker')
  const entries = (form: FormData) => [...form.entries()].map(([name, value]) => [name, typeof value === 'string' ? value : `${value.type}:${value.size}`])
  assert.deepEqual(entries(xhr.body!), entries(fetched[0]!.init.body as FormData), 'the same parts')
  assert.equal(xhr.timeout, UPLOAD_TIMEOUT_MS, 'a try that never answers ends, at the fetch\'s limit')
  xhr.sent(3e6, 5e6)
  xhr.sent(5e6, 5e6)
  assert.deepEqual(progress, [[3e6, 5e6], [5e6, 5e6]])
  xhr.answer(200, '{"filename":"room-scan-1.glb"}', 'content-type: application/json\r\nx-scan: 1\r\n')
  const response = await answer
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-scan'), '1')
  assert.deepEqual(await response.json(), { filename: 'room-scan-1.glb' })
})

test('Finish\'s send answers a refusal as fetch does, and rejects when nothing answers', async () => {
  const refused = new FakeRequest()
  const answer = sendScanWithProgress(sampleBody(), 'room-scan.glb', 'k', () => {}, () => refused)
  refused.answer(500, '{"error":"disk full"}')
  const response = await answer
  assert.equal(response.ok, false)
  assert.equal(response.status, 500)
  const empty = new FakeRequest()
  const noBody = sendScanWithProgress(sampleBody(), 'room-scan.glb', 'k', () => {}, () => empty)
  empty.answer(204, '')
  assert.equal((await noBody).status, 204, 'a status with no body is answered with none')
  for (const how of ['error', 'timeout'] as const) {
    const lost = new FakeRequest()
    const tried = sendScanWithProgress(sampleBody(), 'room-scan.glb', 'k', () => {}, () => lost)
    lost.fail(how)
    await assert.rejects(tried, undefined, `${how}: rejected, as fetch rejects`)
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
  assert.match(server, /allowHeaders: \['Content-Type', 'Authorization', 'MCP-Protocol-Version', 'Idempotency-Key'\]/)
})

// ── Where the outbox is wired ─────────────────────────────────────────────────────────────────────

test('the page keeps the fetch from before the page queue, and only the writer page with a Scan server opens the outbox', () => {
  const main = read('src/main.ts')
  const scanFetch = main.indexOf('const scanFetch = globalThis.fetch.bind(globalThis)')
  const pageQueue = main.indexOf('installPageUploadQueue({ flush: !readOnlyScanner')
  assert.ok(scanFetch > 0, 'the outbox takes the fetch the page had')
  assert.ok(scanFetch < pageQueue, 'before the page queue is put in front of it, so a native shell\'s queue never holds a scan')
  assert.match(main, /const openOutbox = \(\): void => \{\n\s*if \(outboxOpening \|\| readOnlyScanner \|\| appHasNoServer\(\)\) return\n\s*outboxOpening = true\n\s*const opening = openScanOutbox\(\{\n\s*fetch: scanFetch,\n\s*notify: showQueueNotice,\n\s*synced: \(filename, objectIds, sync\) => \{\n\s*announceScanUploaded\(filename, objectIds\)\n\s*if \(sync\) showToast\(document, syncNews\(sync\)\)\n\s*void clearWalks\(\)\n\s*\},\n\s*\}\)\.then\(\(outbox\) => \{\n\s*if \(!outbox\) return\n\s*mountScanOutbox\(outbox, openOutboxPage\)/)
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
  assert.match(source, /function askingForPersistence\(store: ScanOutboxStore\): ScanOutboxStore \{[\s\S]*?add: \(record, body\) => \{\n\s*if \(!asked\) \{/)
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
  const legacy = gltf.indexOf("const resp = await fetch(url, { method: 'POST', body: form })")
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
