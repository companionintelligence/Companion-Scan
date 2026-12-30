/**
 * The multipart reader POST /ingest-video and /ingest-photos write their uploads to disk with (server/multipart_stream.ts,
 * S-08 of the 2026-12-02 iOS review): a browser's form read whole however its bytes are split, each file written as it
 * arrives, what it keeps in memory, the caps (bytes, parts, a file, a field), the bodies it refuses (not a form, cut
 * short, stopped, too slow), that every file it wrote is gone once it refuses, and the answer a route gives for each
 * (ingestUploadFailure). The routes themselves, on the running server, are in ingest_stream_server.test.ts.
 *
 *   node --test tests/unit/server/multipart_stream.test.ts
 */
import { assert, assertEquals, assertRejects } from './assert.ts'
import {
  type FilePartStart,
  ingestUploadFailure,
  MultipartRefusal,
  multipartBoundary,
  refusalStatus,
  type StreamFormOptions,
  streamFormToDisk,
} from '../../../server/multipart_stream.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'

const encoder = new TextEncoder()

/**
 * A body that yields `chunks` one at a time. The high-water mark is zero, so nothing is pulled until something reads:
 * `pulled` is what the reader asked for, and `onPull` runs before each chunk is handed over.
 */
function chunkedBody(chunks: Uint8Array[], onPull?: (index: number) => Promise<void>) {
  let next = 0
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (onPull) await onPull(next)
      if (next < chunks.length) controller.enqueue(chunks[next++])
      else controller.close()
    },
    cancel() {
      cancelled = true
    },
  }, { highWaterMark: 0 })
  return { body, pulled: () => next, cancelled: () => cancelled }
}

function post(body: ReadableStream<Uint8Array> | null, headers: Record<string, string>): Request {
  return new Request('http://scan.test/ingest-video', { method: 'POST', headers, body, duplex: 'half' } as RequestInit)
}

function split(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size))
  return out
}

/** A form as a browser sends it: undici's own encoding, with its boundary. */
async function encoded(form: FormData): Promise<{ bytes: Uint8Array; contentType: string }> {
  const built = new Response(form)
  return { bytes: new Uint8Array(await built.arrayBuffer()), contentType: built.headers.get('content-type')! }
}

/** File bytes that look like the inside of a multipart body: line breaks, dashes and the start of undici's boundary. */
function trickyBytes(size: number): Uint8Array<ArrayBuffer> {
  const noise = randomBytes(size)
  const lure = encoder.encode('\r\n------formdata-undici-0\r\n--\r\n\r\n')
  for (let at = 0; at + lure.length < size; at += 997) noise.set(lure, at)
  return new Uint8Array(noise)
}

/** Writes each file part asked for to `dir`, named by its field and its place among the parts. */
function intoDir(dir: string, keep: (part: FilePartStart) => boolean = () => true) {
  let count = 0
  const asked: FilePartStart[] = []
  return {
    asked,
    fileTarget: (part: FilePartStart) => {
      asked.push(part)
      count += 1
      return keep(part) ? `${dir}/${part.field}-${count}` : null
    },
  }
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'multipart-stream-' })
  try {
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function refusal(promise: () => Promise<unknown>): Promise<MultipartRefusal> {
  return await assertRejects(promise, MultipartRefusal)
}

const BASE: Omit<StreamFormOptions, 'fileTarget'> = { maxBytes: 10_000_000, maxParts: 1000, fields: [] }

// ── The boundary ────────────────────────────────────────────────────────────

test('the boundary is read from multipart/form-data, quoted or not, and from nothing else', () => {
  assertEquals(multipartBoundary('multipart/form-data; boundary=----formdata-undici-012'), '----formdata-undici-012')
  assertEquals(multipartBoundary('Multipart/Form-Data; charset=utf-8; BOUNDARY="a b:c"'), 'a b:c')
  assertEquals(multipartBoundary(`multipart/form-data; boundary=${'x'.repeat(70)}`), 'x'.repeat(70))
  assertEquals(multipartBoundary(`multipart/form-data; boundary=${'x'.repeat(71)}`), null, 'RFC 2046 allows 70')
  assertEquals(multipartBoundary('multipart/form-data; boundary='), null)
  assertEquals(multipartBoundary('multipart/form-data'), null)
  assertEquals(multipartBoundary('multipart/mixed; boundary=abc'), null)
  assertEquals(multipartBoundary('application/x-www-form-urlencoded'), null)
  assertEquals(multipartBoundary(null), null)
})

// ── A form read whole ───────────────────────────────────────────────────────

test('a browser form is read whole however its bytes are split: the fields asked for, and each file on disk byte for byte', async () => {
  const video = trickyBytes(24_000)
  const poseTrack = encoder.encode('{"poses":[{"t":0}]}')
  const form = new FormData()
  form.set('name', 'Kitchen walk')
  form.set('mode', 'person')
  form.set('notes', 'not asked for')
  form.set('video', new Blob([video], { type: 'video/mp4' }), 'clip.mp4')
  form.set('poseTrack', new Blob([poseTrack], { type: 'application/json' }), 'pose-track.json')
  const { bytes, contentType } = await encoded(form)

  for (const size of [1, 7, 4096, bytes.length]) {
    await withDir(async (dir) => {
      const target = intoDir(dir)
      const { body } = chunkedBody(split(bytes, size))
      const read = await streamFormToDisk(post(body, { 'content-type': contentType }), {
        ...BASE,
        fields: ['name', 'mode'],
        fileTarget: target.fileTarget,
      })
      assertEquals(read.get('name'), 'Kitchen walk', `chunks of ${size}`)
      assertEquals(read.get('mode'), 'person')
      assertEquals(read.get('notes'), null, 'a field nobody asked for is dropped')
      const clip = read.file('video')
      assert(clip, `no video at chunks of ${size}`)
      assertEquals({ filename: clip.filename, contentType: clip.contentType, size: clip.size }, {
        filename: 'clip.mp4',
        contentType: 'video/mp4',
        size: video.length,
      })
      assertEquals(new Uint8Array(await fs.readFile(clip.path)), video, `the clip's bytes at chunks of ${size}`)
      const track = read.file('poseTrack')
      assert(track)
      assertEquals(await fs.readFile(track.path, 'utf8'), '{"poses":[{"t":0}]}')
      assertEquals(target.asked.map((part) => part.field), ['video', 'poseTrack'])
    })
  }
})

test('a preamble, padding after a boundary, a part with no headers and an epilogue are read past', async () => {
  await withDir(async (dir) => {
    const text = [
      'a preamble nobody reads',
      '--XyZ \t',
      'Content-Disposition: form-data; name="a"',
      '',
      'one',
      '--XyZ',
      '',
      'a part with no headers',
      '--XyZ',
      'content-disposition: form-data; name="a"',
      '',
      'two',
      '--XyZ--',
      'an epilogue nobody reads',
    ].join('\r\n')
    const read = await streamFormToDisk(post(chunkedBody([encoder.encode(text)]).body, {
      'content-type': 'multipart/form-data; boundary=XyZ',
    }), { ...BASE, fields: ['a'], fileTarget: intoDir(dir).fileTarget })
    assertEquals(read.get('a'), 'one', 'the first value, as FormData.get gives it')
    assertEquals(read.files.length, 0)
  })
})

test('file names keep letters outside ASCII, and the escapes a browser puts in a name are undone', async () => {
  await withDir(async (dir) => {
    const name = 'Küche "front"\nroom.mp4'
    const form = new FormData()
    form.set('video', new Blob([encoder.encode('x')]), name)
    const { bytes, contentType } = await encoded(form)
    const read = await streamFormToDisk(post(chunkedBody([bytes]).body, { 'content-type': contentType }), {
      ...BASE,
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals(read.file('video')?.filename, name)
  })
})

test('a part the caller keeps nothing of is counted, not written', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(300)]), 'a.jpg')
    form.append('files', new Blob([new Uint8Array(500)]), 'b.jpg')
    const { bytes, contentType } = await encoded(form)
    const target = intoDir(dir, (part) => part.filename === 'a.jpg')
    const read = await streamFormToDisk(post(chunkedBody(split(bytes, 64)).body, { 'content-type': contentType }), {
      ...BASE,
      fileTarget: target.fileTarget,
    })
    assertEquals(read.tally('files'), { count: 2, largest: 500 })
    assertEquals(read.files.map((part) => [part.field, part.filename, part.size]), [['files', 'a.jpg', 300]])
    assertEquals(read.file('files')?.filename, 'a.jpg')
    assertEquals(read.tally('video'), { count: 0, largest: 0 }, 'a field no file part used')
    assertEquals((await fs.readdir(dir)).length, 1)
  })
})

test('a kept field sent again is read and dropped: the first value is kept, and a repeat is not held, whatever its size', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.append('stations', '[0,0,1]')
    for (let n = 0; n < 50; n++) form.append('stations', 's'.repeat(5000))
    form.append('name', 'Den')
    const { bytes, contentType } = await encoded(form)
    const read = await streamFormToDisk(post(chunkedBody(split(bytes, 4096)).body, { 'content-type': contentType }), {
      ...BASE,
      fields: ['stations', 'name'],
      // Each repeat is 50 times this: held, it would be refused as too large.
      maxFieldBytes: 100,
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals(read.get('stations'), '[0,0,1]')
    assertEquals(read.get('name'), 'Den')
  })
})

test('a part\'s field name, file name and type are kept to their first 255 characters', async () => {
  await withDir(async (dir) => {
    const field = `f${'x'.repeat(400)}`
    const text = [
      '--XyZ',
      `Content-Disposition: form-data; name="${field}"; filename="${'n'.repeat(1000)}.jpg"`,
      `Content-Type: image/${'t'.repeat(600)}`,
      '',
      'photo',
      '--XyZ--',
    ].join('\r\n')
    const read = await streamFormToDisk(post(chunkedBody([encoder.encode(text)]).body, {
      'content-type': 'multipart/form-data; boundary=XyZ',
    }), { ...BASE, fileTarget: () => `${dir}/photo` })
    const [part] = read.files
    assert(part)
    assertEquals([part.field.length, part.filename.length, part.contentType.length], [255, 255, 255])
    assertEquals(part.field, field.slice(0, 255))
    assertEquals(read.tally(field), { count: 1, largest: 5 }, 'tally takes the name as sent')
  })
})

// ── The caps ────────────────────────────────────────────────────────────────

test('a file part past maxFileBytes is cut off there: its file is removed and the rest of it is still counted', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(5000)]), 'large.jpg')
    form.append('files', new Blob([new Uint8Array(400)]), 'small.jpg')
    const { bytes, contentType } = await encoded(form)
    const read = await streamFormToDisk(post(chunkedBody(split(bytes, 512)).body, { 'content-type': contentType }), {
      ...BASE,
      maxFileBytes: 1000,
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals(read.tally('files'), { count: 2, largest: 5000 }, 'the large one is counted to its end')
    assertEquals(read.files.map((part) => [part.filename, part.size]), [['small.jpg', 400]])
    assertEquals(await fs.readdir(dir), ['files-2'])
  })
})

test('a kept field past maxFieldBytes is refused and what was written removed, and a field nobody asked for may be any size', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.set('video', new Blob([new Uint8Array(100)]), 'clip.mp4')
    form.set('notes', 'n'.repeat(5000))
    form.set('stations', 's'.repeat(101))
    const { bytes, contentType } = await encoded(form)
    const refused = await refusal(() => streamFormToDisk(post(chunkedBody([bytes]).body, { 'content-type': contentType }), {
      ...BASE,
      fields: ['stations'],
      maxFieldBytes: 100,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'field-too-large')
    assertEquals(await fs.readdir(dir), [], 'the video written before it is gone')
  })
})

test('a body with more than maxParts parts is refused as it reaches one more: its files are removed, its body cancelled', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.set('name', 'Den')
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) form.append('files', new Blob([new Uint8Array(200)]), name)
    const { bytes, contentType } = await encoded(form)
    const atCap = await streamFormToDisk(post(chunkedBody(split(bytes, 128)).body, { 'content-type': contentType }), {
      ...BASE,
      maxParts: 4,
      fields: ['name'],
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals([atCap.get('name'), atCap.tally('files').count], ['Den', 3], 'exactly maxParts parts, the field among them')
    for (const file of atCap.files) await fs.rm(file.path)

    const source = chunkedBody(split(bytes, 128))
    const refused = await refusal(() => streamFormToDisk(post(source.body, { 'content-type': contentType }), {
      ...BASE,
      maxParts: 3,
      fields: ['name'],
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals([refused.reason, refused.message], ['too-many-parts', 'the body has more than 3 parts'])
    assertEquals(refusalStatus(refused.reason), 413)
    assertEquals(source.cancelled(), true)
    assertEquals(await fs.readdir(dir), [], 'the photos written before it are gone')
  })
})

test('parts with no name and parts nobody keeps count toward maxParts too', async () => {
  const text = ['--XyZ', '', 'no headers', '--XyZ', 'Content-Disposition: form-data; name="notes"', '', 'n', '--XyZ--'].join('\r\n')
  const refused = await refusal(() => streamFormToDisk(post(chunkedBody([encoder.encode(text)]).body, {
    'content-type': 'multipart/form-data; boundary=XyZ',
  }), { ...BASE, maxParts: 1, fileTarget: () => null }))
  assertEquals(refused.reason, 'too-many-parts')
})

test('a declared length past maxBytes is refused before a byte is read or a file opened', async () => {
  await withDir(async (dir) => {
    const source = chunkedBody([encoder.encode('--XyZ\r\n')])
    const target = intoDir(dir)
    const refused = await refusal(() => streamFormToDisk(post(source.body, {
      'content-type': 'multipart/form-data; boundary=XyZ',
      'content-length': '5000',
    }), { ...BASE, maxBytes: 1000, fileTarget: target.fileTarget }))
    assertEquals(refused.reason, 'too-large')
    assertEquals(source.pulled(), 0)
    assertEquals(target.asked, [])
  })
})

test('a body with no length is cut off once it passes maxBytes, and the files written so far are removed', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(3000)]), 'a.jpg')
    form.append('files', new Blob([new Uint8Array(3000)]), 'b.jpg')
    const { bytes, contentType } = await encoded(form)
    const source = chunkedBody(split(bytes, 1000))
    const refused = await refusal(() => streamFormToDisk(post(source.body, { 'content-type': contentType }), {
      ...BASE,
      maxBytes: 4500,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'too-large')
    assert(source.pulled() < split(bytes, 1000).length, 'the rest of the body was read')
    assertEquals(source.cancelled(), true, 'the body is cancelled')
    assertEquals(await fs.readdir(dir), [])
  })
})

// ── Bodies it refuses ───────────────────────────────────────────────────────

test('a body that is not multipart form data with a boundary is refused before it is read', async () => {
  for (const contentType of ['text/plain', 'application/json', 'multipart/mixed; boundary=XyZ', 'multipart/form-data']) {
    const source = chunkedBody([encoder.encode('--XyZ--')])
    const refused = await refusal(() => streamFormToDisk(post(source.body, { 'content-type': contentType }), {
      ...BASE,
      fileTarget: () => null,
    }))
    assertEquals(refused.reason, 'not-multipart', contentType)
    assertEquals(source.pulled(), 0, contentType)
  }
})

test('a body that ends before its closing boundary is malformed, and what it wrote is removed', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.set('video', new Blob([new Uint8Array(4000)]), 'clip.mp4')
    const { bytes, contentType } = await encoded(form)
    const cut = bytes.subarray(0, bytes.length - 20)
    const refused = await refusal(() => streamFormToDisk(post(chunkedBody(split(cut, 1000)).body, { 'content-type': contentType }), {
      ...BASE,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'malformed')
    assertEquals(await fs.readdir(dir), [])
  })
  for (const text of ['', 'no boundary anywhere', '--XyZ\r\nContent-Disposition: form-data; name="a"\r\n\r\nno end']) {
    const refused = await refusal(() => streamFormToDisk(post(chunkedBody([encoder.encode(text)]).body, {
      'content-type': 'multipart/form-data; boundary=XyZ',
    }), { ...BASE, fileTarget: () => null }))
    assertEquals(refused.reason, 'malformed', JSON.stringify(text))
  }
  const empty = await refusal(() => streamFormToDisk(post(null, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
    ...BASE,
    fileTarget: () => null,
  }))
  assertEquals(empty.reason, 'malformed', 'no body at all')
})

test('a boundary followed by anything but a line break, or headers that never end, are malformed', async () => {
  for (const text of ['--XyZjunk\r\n\r\n--XyZ--', `--XyZ${' '.repeat(65)}\r\n`, `--XyZ\r\n${'A'.repeat(20_000)}`]) {
    const refused = await refusal(() => streamFormToDisk(post(chunkedBody(split(encoder.encode(text), 4096)).body, {
      'content-type': 'multipart/form-data; boundary=XyZ',
    }), { ...BASE, fileTarget: () => null }))
    assertEquals(refused.reason, 'malformed', text.slice(0, 20))
  }
})

test('an upload that stops arriving is refused once idleMs pass: its file is removed and its body cancelled', async () => {
  await withDir(async (dir) => {
    const head = encoder.encode('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\n\r\n')
    const source = chunkedBody([head, new Uint8Array(2000)], async (index) => {
      // The third read never gets an answer, as a phone that lost its connection would leave it.
      if (index === 2) await new Promise(() => {})
    })
    const started = Date.now()
    const refused = await refusal(() => streamFormToDisk(post(source.body, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
      ...BASE,
      idleMs: 50,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'idle')
    assert(Date.now() - started >= 50, 'refused before idleMs passed')
    assertEquals(source.cancelled(), true)
    assertEquals(await fs.readdir(dir), [])
  })
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('an upload that trickles in below minBytesPerSecond on average is refused once rateGraceMs pass, though bytes keep coming', async () => {
  await withDir(async (dir) => {
    const head = encoder.encode('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\n\r\n')
    // Ten bytes every 30 ms, a third of the floor below: never idle, so only the floor ends it.
    const drips = Array.from({ length: 400 }, () => new Uint8Array(10))
    const source = chunkedBody([head, ...drips], async (index) => {
      if (index > 0) await sleep(30)
    })
    const started = Date.now()
    const refused = await refusal(() => streamFormToDisk(post(source.body, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
      ...BASE,
      idleMs: 10_000,
      minBytesPerSecond: 1000,
      rateGraceMs: 150,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'too-slow')
    assertEquals(refused.message, 'the upload arrived slower than 1000 bytes a second on average')
    assertEquals(refusalStatus(refused.reason), 408)
    assert(Date.now() - started >= 150, 'refused before rateGraceMs passed')
    assert(source.pulled() < drips.length, 'the whole trickle was read')
    assertEquals(source.cancelled(), true)
    assertEquals(await fs.readdir(dir), [])
  })
})

test('an upload above the floor is read to its end, however much longer than rateGraceMs it takes', async () => {
  await withDir(async (dir) => {
    const head = encoder.encode('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\n\r\n')
    // 400 bytes every 20 ms, twenty times the floor, for about 300 ms: well past the grace.
    const pieces = Array.from({ length: 15 }, () => new Uint8Array(400))
    const tail = encoder.encode('\r\n--XyZ--\r\n')
    const source = chunkedBody([head, ...pieces, tail], async (index) => {
      if (index > 0) await sleep(20)
    })
    const read = await streamFormToDisk(post(source.body, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
      ...BASE,
      idleMs: 10_000,
      minBytesPerSecond: 1000,
      rateGraceMs: 50,
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals(read.file('video')?.size, 6000)
  })
})

test('a body that fails partway, as when the sender goes away, is malformed, and its file is removed', async () => {
  await withDir(async (dir) => {
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new Error('aborted'))
          return
        }
        sent = true
        controller.enqueue(encoder.encode('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="c.mp4"\r\n\r\nsome bytes'))
      },
    }, { highWaterMark: 0 })
    const refused = await refusal(() => streamFormToDisk(post(body, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
      ...BASE,
      fileTarget: intoDir(dir).fileTarget,
    }))
    assertEquals(refused.reason, 'malformed')
    assertEquals(await fs.readdir(dir), [])
  })
})

test('a write that fails is thrown as it is, not as a refusal, and the files written before it are removed', async () => {
  await withDir(async (dir) => {
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(100)]), 'a.jpg')
    form.append('files', new Blob([new Uint8Array(100)]), 'b.jpg')
    const { bytes, contentType } = await encoded(form)
    let count = 0
    const error = await assertRejects(() => streamFormToDisk(post(chunkedBody([bytes]).body, { 'content-type': contentType }), {
      ...BASE,
      fileTarget: () => (++count === 1 ? `${dir}/a.jpg` : `${dir}/missing/b.jpg`),
    }))
    assert(!(error instanceof MultipartRefusal))
    assertEquals((error as { code?: string }).code, 'ENOENT')
    assertEquals(await fs.readdir(dir), [])
  })
})

// ── Memory ──────────────────────────────────────────────────────────────────

test('the next piece of the body is read only once the last one is on disk', async () => {
  await withDir(async (dir) => {
    const path = `${dir}/video-1`
    const head = encoder.encode('--XyZ\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\n\r\n')
    const pieces = Array.from({ length: 6 }, () => new Uint8Array(randomBytes(1000)))
    const tail = encoder.encode('\r\n--XyZ--\r\n')
    // A delimiter is `\r\n--XyZ`, so the reader may hold back its length less one byte in case one is starting.
    const heldBack = '\r\n--XyZ'.length - 1
    const shortfalls: number[] = []
    // Asked for chunk `index`, the reader has had the head and `index - 1` pieces.
    const source = chunkedBody([head, ...pieces, tail], async (index) => {
      if (index < 2 || index > pieces.length + 1) return
      const onDisk = (await fs.stat(path)).size
      shortfalls.push((index - 1) * 1000 - onDisk)
    })
    const read = await streamFormToDisk(post(source.body, { 'content-type': 'multipart/form-data; boundary=XyZ' }), {
      ...BASE,
      fileTarget: intoDir(dir).fileTarget,
    })
    assertEquals(shortfalls.length, pieces.length)
    for (const shortfall of shortfalls) assert(shortfall <= heldBack, `asked for more with ${shortfall} bytes not yet written`)
    assertEquals(read.file('video')?.size, 6000)
  })
})

// ── The answer a route gives ────────────────────────────────────────────────

test('a refusal is answered 413 past a cap, 408 when the upload stopped or slowed, and 400 otherwise', () => {
  assertEquals(refusalStatus('too-large'), 413)
  assertEquals(refusalStatus('too-many-parts'), 413)
  assertEquals(refusalStatus('field-too-large'), 413)
  assertEquals(refusalStatus('idle'), 408)
  assertEquals(refusalStatus('too-slow'), 408)
  assertEquals(refusalStatus('malformed'), 400)
  assertEquals(refusalStatus('not-multipart'), 400)
})

test('the route\'s answer: 408 with code timeout, 413 in its own words past maxBytes, 400 for no form, and 500 for a write', () => {
  const words = {
    route: 'ingest-video',
    notForm: 'expected multipart/form-data with a video field',
    overCap: { error: 'video exceeds 1500000000 bytes', maxBytes: 1_500_000_000 },
    writeFailed: 'could not buffer video',
  }
  const logged: unknown[][] = []
  const log = (...data: unknown[]) => logged.push(data)
  const answer = (reason: ConstructorParameters<typeof MultipartRefusal>[0], message = 'the refusal\'s own words') =>
    ingestUploadFailure(new MultipartRefusal(reason, message), words, log)

  assertEquals(answer('idle', 'the upload stopped: nothing arrived for 120 s'), {
    status: 408,
    body: { error: 'the upload stopped: nothing arrived for 120 s', code: 'timeout' },
  })
  assertEquals(answer('too-slow'), { status: 408, body: { error: 'the refusal\'s own words', code: 'timeout' } })
  assertEquals(answer('too-large'), { status: 413, body: words.overCap })
  assertEquals(answer('too-many-parts', 'the body has more than 32 parts'), { status: 413, body: { error: 'the body has more than 32 parts' } })
  assertEquals(answer('field-too-large'), { status: 413, body: { error: 'the refusal\'s own words' } })
  for (const reason of ['malformed', 'not-multipart'] as const) {
    assertEquals(answer(reason), { status: 400, body: { error: words.notForm, code: 'bad-request' } }, reason)
  }
  assertEquals(logged, [], 'a refusal is the sender\'s, and is not logged as a failure')

  const failure = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  assertEquals(ingestUploadFailure(failure, words, log), { status: 500, body: { error: 'could not buffer video' } })
  assertEquals(logged.length, 1)
  assertEquals(logged[0]?.[0], '[ingest-video] could not buffer the upload:')
  assert(logged[0]?.[1] === failure, 'the error itself is logged')
})

// ── What POST /upload-scan asks of it (server/scan_upload_form.ts) ──────────────

test('firstPart says whether the first part sent under a field asked for was text or a file, as FormData.get gives it', async () => {
  const form = new FormData()
  form.append('file', 'sent as text first')
  form.append('file', new Blob([encoder.encode('glb')]), 'scan.glb')
  form.append('metadata', new Blob([encoder.encode('{}')]), 'meta.json')
  form.append('metadata', '{"a":1}')
  form.append('roomPlan', '{}')
  const { bytes, contentType } = await encoded(form)
  const fetched = await new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType } }).formData()
  await withDir(async (dir) => {
    const read = await streamFormToDisk(post(chunkedBody(split(bytes, 5)).body, { 'content-type': contentType }), {
      ...BASE,
      fields: ['file', 'metadata', 'roomPlan', 'notSent'],
      ...intoDir(dir),
    })
    for (const name of ['file', 'metadata', 'roomPlan', 'notSent']) {
      const value = fetched.get(name)
      assertEquals(read.firstPart(name), value === null ? null : typeof value === 'string' ? 'text' : 'file', name)
    }
    assertEquals(read.get('file'), 'sent as text first')
    assertEquals(read.get('metadata'), '{"a":1}', 'the text is still kept, though a file came first')
  })
})

test('memoryTarget keeps a file part in memory up to its cap, in the order sent, and only counts one past it', async () => {
  const small = randomBytes(300)
  const large = randomBytes(5000)
  const form = new FormData()
  form.append('crop:a', new Blob([small]), 'a.jpg')
  form.append('file', new Blob([large]), 'scan.glb')
  form.append('crop:b', new Blob([large]), 'b.jpg')
  form.append('crop:c', new Blob([]), 'c.jpg')
  const { bytes, contentType } = await encoded(form)
  await withDir(async (dir) => {
    const target = intoDir(dir)
    const read = await streamFormToDisk(post(chunkedBody(split(bytes, 64)).body, { 'content-type': contentType }), {
      ...BASE,
      ...target,
      memoryTarget: (part) => (part.field.startsWith('crop:') ? 1000 : null),
    })
    assertEquals(read.inMemory.map((part) => [part.field, part.filename, part.size]), [['crop:a', 'a.jpg', 300], ['crop:b', 'b.jpg', 5000], ['crop:c', 'c.jpg', 0]])
    assertEquals(read.inMemory[0]!.bytes, new Uint8Array(small))
    assertEquals(read.inMemory[1]!.bytes, null, 'past its cap nothing of it is kept')
    assertEquals(read.inMemory[2]!.bytes, new Uint8Array(0))
    assertEquals(target.asked.map((part) => part.field), ['file'], 'a part kept in memory is not offered to fileTarget')
    assertEquals(await fs.readdir(dir), ['file-1'])
    assertEquals(read.tally('crop:b'), { count: 1, largest: 5000 }, 'it is counted with the rest')
  })
})

test('idleMs Infinity sets no idle limit', async () => {
  const form = new FormData()
  form.set('name', 'slow')
  const { bytes, contentType } = await encoded(form)
  await withDir(async (dir) => {
    const { body } = chunkedBody(split(bytes, 16), () => new Promise((resolve) => setTimeout(resolve, 20)))
    const read = await streamFormToDisk(post(body, { 'content-type': contentType }), {
      ...BASE,
      fields: ['name'],
      idleMs: Number.POSITIVE_INFINITY,
      minBytesPerSecond: 0,
      ...intoDir(dir),
    })
    assertEquals(read.get('name'), 'slow')
  })
})
