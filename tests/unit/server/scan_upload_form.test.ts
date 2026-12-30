/**
 * The body of POST /upload-scan read as it arrives (server/scan_upload_form.ts) reads as Response.formData() read it:
 * the first part under each name, the scan file byte for byte, the crops kept and refused, the same null for a body
 * over the cap and the same throw for a body it cannot read. The scan file goes through `tmpDir` while the body
 * arrives, and nothing is left there. The route on the running server is in scan_upload_stream.test.ts.
 *
 *   node --test tests/unit/server/scan_upload_form.test.ts
 */
import { assert, assertEquals, assertRejects } from './assert.ts'
import { readScanUploadForm, type ScanUploadForm } from '../../../server/scan_upload_form.ts'
import { cropsOfForm, MAX_CROP_BYTES } from '../../../server/scan_crops.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'

const encoder = new TextEncoder()
const OPTIONS = { maxBytes: 10_000_000, fileField: 'file', textFields: ['metadata', 'roomPlan'] }

/** A JPEG as far as the crops are concerned: its first three bytes, then `size - 3` more. */
function jpeg(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(randomBytes(size))
  bytes.set([0xff, 0xd8, 0xff])
  return bytes
}

/** A body that yields `bytes` in pieces of `size`, waiting for `gate` before the piece at `gateAt`. */
function body(bytes: Uint8Array, size: number, gate?: { at: number; open: Promise<void> }): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (gate && at >= gate.at) await gate.open
      if (at >= bytes.length) return controller.close()
      controller.enqueue(bytes.slice(at, at + size))
      at += size
    },
  }, { highWaterMark: 0 })
}

function post(stream: ReadableStream<Uint8Array> | string, headers: Record<string, string>): Request {
  return new Request('http://scan.test/upload-scan', { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit)
}

async function encoded(form: FormData): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }> {
  const built = new Response(form)
  return { bytes: new Uint8Array(await built.arrayBuffer()), contentType: built.headers.get('content-type')! }
}

async function withTmp(run: (tmpDir: string) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'scan-upload-form-' })
  const tmpDir = `${root}/tmp`
  try {
    await run(tmpDir)
    assertEquals(await fs.readdir(tmpDir).catch(() => []), [], 'nothing is left in tmp')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

/** What the route reads from a form: each field as text, as a file's name and bytes, or as not sent, and the crops. */
async function asRouteReadsIt(form: Pick<ScanUploadForm, 'get' | 'crops'>) {
  const fields: Record<string, unknown> = {}
  for (const name of ['file', 'metadata', 'roomPlan']) {
    const value = form.get(name)
    fields[name] = value === null || typeof value === 'string' ? value
      : name === 'file' ? { name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) }
      : 'a file'
  }
  return { fields, crops: await form.crops() }
}

/** What the route read on main: Response.formData(). */
async function fetched(bytes: Uint8Array<ArrayBuffer>, contentType: string) {
  const form = await new Response(bytes, { headers: { 'content-type': contentType } }).formData()
  return asRouteReadsIt({ get: (name) => form.get(name), crops: () => cropsOfForm(form) })
}

test('a scan upload as the app sends it reads as formData() read it: the file byte for byte, the text and the crops', async () => {
  const glb = new Uint8Array(randomBytes(200_000))
  const form = new FormData()
  form.append('file', new Blob([glb], { type: 'model/gltf-binary' }), 'Kitchen scan.glb')
  form.append('metadata', JSON.stringify({ sessionId: 's-1', detections: [{ objectId: 'sofa_001' }] }))
  form.append('roomPlan', '{"walls":[]}')
  form.append('crop:sofa_001', new Blob([jpeg(4000)], { type: 'image/jpeg' }), 'sofa_001.jpg')
  form.append('crop:../escape', new Blob([jpeg(100)]), 'x.jpg')
  form.append('crop:lamp_002', new Blob([encoder.encode('not a picture')]), 'lamp_002.jpg')
  form.append('crop:table_003', new Blob([jpeg(MAX_CROP_BYTES + 1)]), 'table_003.jpg')
  form.append('crop:sofa_001', new Blob([jpeg(10)]), 'again.jpg')
  form.append('crop:chair_004', new Blob([jpeg(MAX_CROP_BYTES)]), 'chair_004.jpg')
  const { bytes, contentType } = await encoded(form)
  const expected = await fetched(bytes, contentType)
  assertEquals(expected.crops.crops.size, 2)
  assertEquals(expected.crops.refused.length, 4)
  for (const size of [1, 1000, 65_536, bytes.length]) {
    await withTmp(async (tmpDir) => {
      const read = await readScanUploadForm(post(body(bytes, size), { 'content-type': contentType }), { ...OPTIONS, tmpDir })
      assert(read, 'read')
      assertEquals(await asRouteReadsIt(read), expected, `in pieces of ${size}`)
    })
  }
})

test('the first part under a name is the one read, text or a file, as FormData.get gives it', async () => {
  const form = new FormData()
  form.append('file', 'a file field sent as text')
  form.append('file', new Blob([encoder.encode('glTF')]), 'late.glb')
  form.append('metadata', new Blob([encoder.encode('{}')]), 'metadata.json')
  form.append('metadata', '{"sent":"second"}')
  form.append('roomPlan', new Blob([encoder.encode('{}')]), 'room.json')
  const { bytes, contentType } = await encoded(form)
  const expected = await fetched(bytes, contentType)
  assertEquals(expected.fields, { file: 'a file field sent as text', metadata: 'a file', roomPlan: 'a file' })
  await withTmp(async (tmpDir) => {
    const read = await readScanUploadForm(post(body(bytes, 333), { 'content-type': contentType }), { ...OPTIONS, tmpDir })
    assertEquals(await asRouteReadsIt(read!), expected)
  })

  const second = new FormData()
  second.append('file', new Blob([encoder.encode('first')]), 'first.glb')
  second.append('file', new Blob([encoder.encode('second')]), 'second.glb')
  const two = await encoded(second)
  await withTmp(async (tmpDir) => {
    const read = await readScanUploadForm(post(body(two.bytes, 50), { 'content-type': two.contentType }), { ...OPTIONS, tmpDir })
    assertEquals(await asRouteReadsIt(read!), await fetched(two.bytes, two.contentType))
  })
})

test('a scan file named by filename* or name* (RFC 8187) reads as formData() read it, not as text or as no part', async () => {
  const boundary = 'b'.repeat(30)
  const contentType = `multipart/form-data; boundary=${boundary}`
  for (const disposition of [
    `form-data; name="file"; filename*=UTF-8''K%C3%BCche%20scan.glb`,
    `form-data; name="file"; filename="fallback.glb"; filename*=utf-8''K%C3%BCche.glb`,
    `form-data; name*=UTF-8''file; filename="scan.glb"`,
  ]) {
    const bytes = new Uint8Array(encoder.encode(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n\r\nglTF\r\n--${boundary}--\r\n`))
    const expected = await fetched(bytes, contentType)
    assert(expected.fields['file'] !== null && typeof expected.fields['file'] === 'object', `formData() reads a file: ${disposition}`)
    await withTmp(async (tmpDir) => {
      const read = await readScanUploadForm(post(body(bytes, 7), { 'content-type': contentType }), { ...OPTIONS, tmpDir })
      assertEquals(await asRouteReadsIt(read!), expected, disposition)
    })
  }
})

test('a body over the cap is null, by its declared length or as it arrives, and leaves nothing in tmp', async () => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(randomBytes(50_000))]), 'big.glb')
  const { bytes, contentType } = await encoded(form)
  await withTmp(async (tmpDir) => {
    const options = { ...OPTIONS, maxBytes: 20_000, tmpDir }
    const declared = post(body(bytes, 4096), { 'content-type': contentType, 'content-length': String(bytes.length) })
    assertEquals(await readScanUploadForm(declared, options), null)
    assertEquals(await readScanUploadForm(post(body(bytes, 4096), { 'content-type': contentType }), options), null)
  })
})

test('a body cut short throws, as formData() did, rather than reading as a form with no file', async () => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(randomBytes(30_000))]), 'scan.glb')
  const { bytes, contentType } = await encoded(form)
  const cut = bytes.subarray(0, 20_000)
  await assertRejects(() => new Response(cut, { headers: { 'content-type': contentType } }).formData())
  await withTmp(async (tmpDir) => {
    await assertRejects(() => readScanUploadForm(post(body(cut, 4096), { 'content-type': contentType }), { ...OPTIONS, tmpDir }))
  })
})

test('a body that is not multipart is read by formData() as before', async () => {
  await withTmp(async (tmpDir) => {
    const read = await readScanUploadForm(post('metadata=%7B%7D&file=x', { 'content-type': 'application/x-www-form-urlencoded' }), { ...OPTIONS, tmpDir })
    assertEquals((await asRouteReadsIt(read!)).fields, { file: 'x', metadata: '{}', roomPlan: null })
    await assertRejects(() => readScanUploadForm(post('{}', { 'content-type': 'application/json' }), { ...OPTIONS, tmpDir }))
  })
})

test('the scan file is written to tmp as it arrives, before the body has ended', async () => {
  const glb = new Uint8Array(randomBytes(300_000))
  const form = new FormData()
  form.append('file', new Blob([glb]), 'scan.glb')
  form.append('metadata', '{}')
  const { bytes, contentType } = await encoded(form)
  let open!: () => void
  const gate = { at: 200_000, open: new Promise<void>((resolve) => (open = resolve)) }
  await withTmp(async (tmpDir) => {
    const reading = readScanUploadForm(post(body(bytes, 10_000, gate), { 'content-type': contentType }), { ...OPTIONS, tmpDir })
    let written = 0
    for (let n = 0; n < 200 && written < 150_000; n++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      const names = await fs.readdir(tmpDir).catch(() => [])
      written = names.length === 1 ? (await fs.stat(`${tmpDir}/${names[0]}`)).size : 0
    }
    assert(written >= 150_000, `${written} bytes of the scan were on disk while the body was held`)
    open()
    const read = await reading
    assertEquals(new Uint8Array(await (read!.get('file') as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer()), glb)
  })
})
