/**
 * The object photos of a scan upload that has to wait (src/shared/queued-pictures.ts, src/page-upload-queue.ts, public/sw.js).
 *
 * A scan upload is one multipart body: the GLB, its details, a room part, and a `crop:<objectId>` photo for each object. A scan
 * that has to wait (no network, or the server wants a sign-in) is kept whole and may be sent days later, with no page open, so
 * the photos in it would outlive the run of the app that took them. They are taken out as the upload is stored, and out of what
 * an earlier build stored; the scan, its details and its room are not touched, and a scan is never deleted to get there.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/queued_pictures.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { CROP_FIELD_PREFIX } from '../../../src/shared/scan-crops.ts'
import { withoutObjectPhotos } from '../../../src/shared/queued-pictures.ts'
import {
  createPageUploadQueue,
  forgetQueuedPictures,
  type QueueNotice,
  type QueueStore,
  type QueuedRequest,
} from '../../../src/page-upload-queue.ts'

const SERVER = 'https://scan.example.test'
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0, 1, 2, 3, 255, 254, 253])
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 0xff, 0xd9])

/** A scan upload as src/export/gltf.ts builds it: the GLB, its details, a room, and a photo for each object. */
function scanForm(objects: string[] = ['chair_001', 'lamp_002'], extra: Record<string, string> = {}): FormData {
  const form = new FormData()
  form.append('file', new Blob([GLB], { type: 'model/gltf-binary' }), 'room.glb')
  form.append('metadata', JSON.stringify({ detectionCount: objects.length, labels: objects }))
  form.append('roomPlan', '{"walls":4}')
  for (const [name, value] of Object.entries(extra)) form.append(name, value)
  for (const id of objects) form.append(`${CROP_FIELD_PREFIX}${id}`, new Blob([PHOTO], { type: 'image/jpeg' }), `${id}.jpg`)
  return form
}

async function encoded(form: FormData): Promise<{ body: ArrayBuffer, contentType: string }> {
  const response = new Response(form)
  return { body: await response.arrayBuffer(), contentType: response.headers.get('Content-Type')! }
}

async function partsOf(body: ArrayBuffer, contentType: string): Promise<Map<string, Array<string | { name: string, bytes: number[], type: string }>>> {
  const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData()
  const parts = new Map<string, Array<string | { name: string, bytes: number[], type: string }>>()
  for (const [name, value] of form.entries()) {
    const entry = typeof value === 'string' ? value : { name: value.name, bytes: [...new Uint8Array(await value.arrayBuffer())], type: value.type }
    parts.set(name, [...(parts.get(name) ?? []), entry])
  }
  return parts
}

test('the photo parts are taken out, and the scan, its details and its room come out byte for byte as they went in', async () => {
  const { body, contentType } = await encoded(scanForm())
  const out = await withoutObjectPhotos(body, contentType)
  assert.ok(out)
  assert.equal(out.removed, 2)
  assert.notEqual(out.contentType, contentType, 'a new body has a new boundary, and the type names it')
  const before = await partsOf(body, contentType)
  const after = await partsOf(out.body, out.contentType)
  assert.deepEqual([...after.keys()], ['file', 'metadata', 'roomPlan'])
  for (const name of ['file', 'metadata', 'roomPlan']) assert.deepEqual(after.get(name), before.get(name), name)
  assert.deepEqual((after.get('file')![0] as { bytes: number[] }).bytes, [...GLB], 'the GLB is the same bytes')
  assert.equal(out.body.byteLength < body.byteLength, true)
})

test('a part that only looks like a photo is left: only the `crop:` fields go', async () => {
  const { body, contentType } = await encoded(scanForm(['chair_001'], { cropped: 'x', 'not-crop:a': 'y' }))
  const out = await withoutObjectPhotos(body, contentType)
  assert.deepEqual([...(await partsOf(out!.body, out!.contentType)).keys()], ['file', 'metadata', 'roomPlan', 'cropped', 'not-crop:a'])
})

test('a body with no photo comes back as it was, byte for byte, and says none was removed', async () => {
  const { body, contentType } = await encoded(scanForm([]))
  const out = await withoutObjectPhotos(body, contentType)
  assert.equal(out?.removed, 0)
  assert.equal(out?.body, body, 'the very same bytes, not a copy rewritten')
  assert.equal(out?.contentType, contentType)
})

test('a body that is not the form it says it is is not touched: null, so the row is left as it is', async () => {
  assert.equal(await withoutObjectPhotos(new TextEncoder().encode('not a form').buffer as ArrayBuffer, 'multipart/form-data; boundary=zzz'), null)
  assert.equal(await withoutObjectPhotos(new TextEncoder().encode('{}').buffer as ArrayBuffer, 'application/json'), null)
  assert.equal(await withoutObjectPhotos(new ArrayBuffer(0), null), null)
})

// ── The page's queue ─────────────────────────────────────────────────────────────────────────────

function memoryStore(): QueueStore & { rows: Map<string, QueuedRequest> } {
  const rows = new Map<string, QueuedRequest>()
  return {
    rows,
    keys: async () => [...rows.keys()],
    getAll: async () => [...rows.values()],
    get: async (id) => rows.get(id),
    put: async (record) => { rows.set(record.id, structuredClone(record)) },
    delete: async (id) => { rows.delete(id) },
  }
}

function rig(status: number | 'down' = 'down') {
  const store = memoryStore()
  const notices: QueueNotice[] = []
  const sent: Array<{ url: string, contentType: string | null, body: ArrayBuffer }> = []
  const network = { mode: status as number | 'down' }
  let n = 0
  const queue = createPageUploadQueue({
    store,
    notify: (notice) => notices.push(notice),
    now: () => 1_700_000_000_000,
    random: () => `r${++n}`,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      sent.push({ url: request.url, contentType: request.headers.get('content-type'), body: await request.arrayBuffer() })
      if (network.mode === 'down') throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ filename: 'room.glb' }), { status: network.mode })
    },
  })
  return { store, notices, sent, network, queue }
}

test('a scan that has to wait is stored without its object photos, whether the network is down or the server wants a sign-in', async () => {
  for (const how of ['offline', 'sign-in'] as const) {
    const r = rig()
    const request = new Request(`${SERVER}/upload-scan`, { method: 'POST', body: scanForm() })
    if (how === 'offline') await r.queue.fetch(request)
    else assert.equal(await r.queue.hold(request, 401), true)
    const [row] = [...r.store.rows.values()]
    assert.ok(row, how)
    assert.equal(row.withoutPictures, true)
    const type = row.headers.find(([name]) => name === 'content-type')![1]
    const parts = await partsOf(row.body, type)
    assert.deepEqual([...parts.keys()], ['file', 'metadata', 'roomPlan'], `${how}: no photo is kept`)
    assert.deepEqual((parts.get('file')![0] as { bytes: number[] }).bytes, [...GLB], `${how}: the scan is`)
    assert.equal(row.headers.filter(([name]) => name === 'content-type').length, 1)
  }
})

test('what is sent later is that body, with the type that names its boundary', async () => {
  const r = rig()
  await r.queue.fetch(`${SERVER}/upload-scan`, { method: 'POST', body: scanForm() })
  r.network.mode = 200
  r.sent.length = 0
  await r.queue.flush()
  assert.equal(r.sent.length, 1)
  const parts = await partsOf(r.sent[0]!.body, r.sent[0]!.contentType!)
  assert.deepEqual([...parts.keys()], ['file', 'metadata', 'roomPlan'])
  assert.equal(r.store.rows.size, 0)
})

test('a write that is not a scan upload is kept as it came, photos or not', async () => {
  const r = rig()
  const form = new FormData()
  form.append('crop:a', new Blob([PHOTO]), 'a.jpg')
  await r.queue.fetch(`${SERVER}/upload-summary`, { method: 'POST', body: form })
  const [row] = [...r.store.rows.values()]
  assert.equal(row?.withoutPictures, undefined)
  assert.deepEqual([...(await partsOf(row!.body, row!.headers.find(([name]) => name === 'content-type')![1])).keys()], ['crop:a'])
})

/** A row as an earlier build stored it: the whole body, photos in it. */
async function oldRow(id: string, extra: Partial<QueuedRequest> = {}): Promise<QueuedRequest> {
  const { body, contentType } = await encoded(scanForm())
  return { id, url: `${SERVER}/upload-scan`, method: 'POST', headers: [['content-type', contentType]], body, createdAt: 0, attempts: 0, ...extra }
}

test('a row an earlier build stored whole is sent without the photos, and rewritten so', async () => {
  const r = rig(200)
  const row = await oldRow('1700000000000-scan-a')
  r.store.rows.set(row.id, row)
  r.network.mode = 503
  await r.queue.flush()
  const [kept] = [...r.store.rows.values()]
  assert.equal(kept?.withoutPictures, true, 'a failed try leaves it clean, and counted')
  assert.equal(kept?.attempts, 1)
  assert.deepEqual([...(await partsOf(r.sent[0]!.body, r.sent[0]!.contentType!)).keys()], ['file', 'metadata', 'roomPlan'], 'not even that try carried a photo')
  r.network.mode = 200
  await r.queue.flush()
  assert.equal(r.store.rows.size, 0)
})

test('the launch cleanup takes the photos out of every waiting scan, keeps every row, and leaves the rest alone', async () => {
  const store = memoryStore()
  const scan = await oldRow('1700000000000-scan-a')
  const held = await oldRow('1700000000001-scan-b_held')
  const clean = await oldRow('1700000000002-scan-c', { withoutPictures: true })
  const summary: QueuedRequest = { id: '1700000000003-summary-d', url: `${SERVER}/upload-summary`, method: 'POST', headers: [], body: new TextEncoder().encode('summary').buffer as ArrayBuffer, createdAt: 0, attempts: 0 }
  for (const row of [scan, held, clean, summary]) store.rows.set(row.id, row)
  const cleanBody = clean.body
  assert.equal(await forgetQueuedPictures(store), 2, 'two had photos')
  assert.deepEqual([...store.rows.keys()].sort(), [scan.id, held.id, clean.id, summary.id].sort(), 'nothing was deleted, and no id changed')
  for (const id of [scan.id, held.id]) {
    const row = store.rows.get(id)!
    assert.equal(row.withoutPictures, true)
    assert.deepEqual([...(await partsOf(row.body, row.headers[0]![1])).keys()], ['file', 'metadata', 'roomPlan'], id)
  }
  assert.equal(store.rows.get(clean.id)!.body, cleanBody, 'a row already clean is not read again and not rewritten')
  assert.equal(new TextDecoder().decode(store.rows.get(summary.id)!.body), 'summary')
  assert.equal(await forgetQueuedPictures(store), 0, 'and a second pass finds nothing')
})

test('a row that cannot be read as a form is kept exactly as it is', async () => {
  const store = memoryStore()
  const odd: QueuedRequest = { id: '1700000000000-scan-a', url: `${SERVER}/upload-scan`, method: 'POST', headers: [['content-type', 'multipart/form-data; boundary=zzz']], body: new TextEncoder().encode('garbage').buffer as ArrayBuffer, createdAt: 0, attempts: 0 }
  store.rows.set(odd.id, odd)
  assert.equal(await forgetQueuedPictures(store), 0)
  assert.deepEqual(store.rows.get(odd.id), odd)
})

// ── The worker's copy ────────────────────────────────────────────────────────────────────────────

function worker() {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  const context = vm.createContext({ self: { addEventListener() {} }, Request, Response, URL, Headers, FormData, Blob })
  vm.runInContext(read('public/sw.js'), context, { filename: 'public/sw.js' })
  return (expression: string) => vm.runInContext(expression, context)
}

test('the worker takes out the same parts and no others, and answers null for what the page answers null for', async () => {
  const sw = worker()
  assert.equal(sw('CROP_FIELD_PREFIX'), CROP_FIELD_PREFIX)
  const withoutObjectPhotosInWorker = sw('withoutObjectPhotos') as typeof withoutObjectPhotos
  for (const objects of [['chair_001', 'lamp_002'], [], ['a']]) {
    const { body, contentType } = await encoded(scanForm(objects, { cropped: 'x' }))
    const page = await withoutObjectPhotos(body, contentType)
    const inWorker = await withoutObjectPhotosInWorker(body, contentType)
    assert.equal(inWorker?.removed, page?.removed)
    assert.deepEqual([...(await partsOf(inWorker!.body, inWorker!.contentType)).entries()], [...(await partsOf(page!.body, page!.contentType)).entries()])
  }
  for (const [text, type] of [['garbage', 'multipart/form-data; boundary=zzz'], ['{}', 'application/json'], ['x', null]] as const) {
    assert.equal(await withoutObjectPhotosInWorker(new TextEncoder().encode(text).buffer as ArrayBuffer, type), null)
  }
})
