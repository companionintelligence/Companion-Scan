/**
 * server unit tests for HTTP range parsing.
 *
 * These cases cover the parser and response builder in server/http_range.ts. The subtle ones
 * are the inclusive end, the suffix form (`bytes=-N`
 * means the LAST N bytes), and the difference between a header that must be
 * ignored (malformed ⇒ 200 full body) and one that must be refused
 * (well-formed but unsatisfiable ⇒ 416).
 */
import { assert, assertEquals } from './assert.ts'
import {
  contentRangeHeader,
  fileBody,
  notModified,
  parseRange,
  rangedResponse,
  rangeLength,
  unsatisfiedRangeHeader,
} from '../../../server/http_range.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { makeTempDir } from '../../../server/fs_util.ts'

const SIZE = 1000

test('bytes=0- covers the whole file', () => {
  const r = parseRange('bytes=0-', SIZE)
  assertEquals(r, { kind: 'ok', range: { start: 0, end: 999 } })
})

test('an explicit range keeps its INCLUSIVE end', () => {
  const r = parseRange('bytes=100-199', SIZE)
  assertEquals(r, { kind: 'ok', range: { start: 100, end: 199 } })
  if (r.kind === 'ok') assertEquals(rangeLength(r.range), 100)
})

test('bytes=-500 is the LAST 500 bytes, not the first', () => {
  const r = parseRange('bytes=-500', SIZE)
  assertEquals(r, { kind: 'ok', range: { start: 500, end: 999 } })
})

test('a suffix longer than the file is satisfied by the whole file', () => {
  const r = parseRange('bytes=-99999', SIZE)
  assertEquals(r, { kind: 'ok', range: { start: 0, end: 999 } })
})

test('an end past the file is clamped rather than refused', () => {
  const r = parseRange('bytes=900-99999', SIZE)
  assertEquals(r, { kind: 'ok', range: { start: 900, end: 999 } })
})

test('a start at or past the end is unsatisfiable', () => {
  assertEquals(parseRange('bytes=1000-', SIZE).kind, 'unsatisfiable')
  assertEquals(parseRange('bytes=99999-', SIZE).kind, 'unsatisfiable')
})

test('an inverted range is unsatisfiable', () => {
  assertEquals(parseRange('bytes=500-100', SIZE).kind, 'unsatisfiable')
})

test('a malformed header is ignored, not refused', () => {
  // Per spec: an unparseable Range must be ignored and the full body served.
  for (const bad of ['', 'items=0-10', 'bytes', 'bytes=', 'bytes=abc-def', 'bytes=-', null, undefined]) {
    assertEquals(parseRange(bad, SIZE).kind, 'none', `${bad} should be ignored`)
  }
})

test('a multi-range request falls back to the whole body', () => {
  // Real players do not use these, and a wrong multipart/byteranges response is
  // worse than not offering one.
  assertEquals(parseRange('bytes=0-99,200-299', SIZE).kind, 'none')
})

test('an empty file cannot satisfy any range', () => {
  assertEquals(parseRange('bytes=0-', 0).kind, 'unsatisfiable')
})

test('header builders match the wire format', () => {
  assertEquals(contentRangeHeader({ start: 0, end: 1023 }, 4096), 'bytes 0-1023/4096')
  assertEquals(unsatisfiedRangeHeader(4096), 'bytes */4096')
})

// ── rangedResponse ──────────────────────────────────────────────────────────

const body = new Uint8Array(SIZE).map((_, i) => i % 256)
const readAll = () => Promise.resolve(body)
const readRange = (start: number, length: number) => Promise.resolve(body.slice(start, start + length))

test('no Range header returns 200 and still advertises range support', async () => {
  const res = await rangedResponse({
    rangeHeader: null, size: SIZE, contentType: 'video/mp4', readRange, readAll,
  })
  assertEquals(res.status, 200)
  // A player only asks for a range if it knows ranges are available.
  assertEquals(res.headers.get('Accept-Ranges'), 'bytes')
  assertEquals(res.headers.get('Content-Length'), String(SIZE))
  assertEquals((await res.arrayBuffer()).byteLength, SIZE)
})

test('a satisfied range returns 206 with exactly the requested bytes', async () => {
  const res = await rangedResponse({
    rangeHeader: 'bytes=0-1023', size: SIZE, contentType: 'video/mp4', readRange, readAll,
  })
  assertEquals(res.status, 206)
  assertEquals(res.headers.get('Content-Range'), `bytes 0-999/${SIZE}`)
  assertEquals((await res.arrayBuffer()).byteLength, SIZE)
})

test('a mid-file range returns exactly its length', async () => {
  const res = await rangedResponse({
    rangeHeader: 'bytes=100-199', size: SIZE, contentType: 'video/mp4', readRange, readAll,
  })
  assertEquals(res.status, 206)
  assertEquals(res.headers.get('Content-Range'), `bytes 100-199/${SIZE}`)
  assertEquals((await res.arrayBuffer()).byteLength, 100)
})

test('an unsatisfiable range returns 416 with a size-only Content-Range', async () => {
  const res = await rangedResponse({
    rangeHeader: 'bytes=99999-', size: SIZE, contentType: 'video/mp4', readRange, readAll,
  })
  assertEquals(res.status, 416)
  assertEquals(res.headers.get('Content-Range'), `bytes */${SIZE}`)
})

test('an unranged request with a streamAll streams the file and never calls readAll', async () => {
  let readAllCalls = 0
  const res = await rangedResponse({
    rangeHeader: null,
    size: SIZE,
    contentType: 'application/octet-stream',
    readRange,
    readAll: () => { readAllCalls++; return readAll() },
    streamAll: () => new Response(body).body as ReadableStream<Uint8Array>,
  })
  assertEquals(res.status, 200)
  assertEquals(res.headers.get('Content-Length'), String(SIZE))
  assertEquals((await res.arrayBuffer()).byteLength, SIZE)
  assertEquals(readAllCalls, 0, 'a file too large to hold is never read whole')
})

test('an unranged request with neither readAll nor streamAll is a programming error, not an empty body', async () => {
  let thrown: unknown = null
  try {
    await rangedResponse({ rangeHeader: null, size: SIZE, contentType: 'video/mp4', readRange })
  } catch (e) {
    thrown = e
  }
  assert(thrown instanceof Error, 'it throws')
})

test('extra headers reach every response, ranged or not, and a range still wins the status', async () => {
  const extraHeaders = { ETag: 'W/"abc"', 'Last-Modified': 'Thu, 11 Dec 2026 00:00:00 GMT' }
  const whole = await rangedResponse({ rangeHeader: null, size: SIZE, contentType: 'video/mp4', readRange, readAll, extraHeaders })
  assertEquals(whole.headers.get('ETag'), 'W/"abc"')
  assertEquals(whole.headers.get('Last-Modified'), extraHeaders['Last-Modified'])
  const part = await rangedResponse({ rangeHeader: 'bytes=0-9', size: SIZE, contentType: 'video/mp4', readRange, readAll, extraHeaders })
  assertEquals(part.status, 206)
  assertEquals(part.headers.get('ETag'), 'W/"abc"')
})

test('If-None-Match matches the current ETag weakly, a list, or *, and nothing else', () => {
  assertEquals(notModified('W/"abc"', 'W/"abc"'), true)
  assertEquals(notModified('"abc"', 'W/"abc"'), true, 'the weak comparison ignores W/')
  assertEquals(notModified('"x", W/"abc"', 'W/"abc"'), true, 'one of a list')
  assertEquals(notModified('*', 'W/"abc"'), true)
  assertEquals(notModified('W/"other"', 'W/"abc"'), false)
  assertEquals(notModified(null, 'W/"abc"'), false)
  assertEquals(notModified('', 'W/"abc"'), false)
})

/** A temp folder for one case, removed after it. */
async function inTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.realpath(await makeTempDir({ prefix: 'file-body-' }))
  try {
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
}

/** Bytes that differ along their length, so a piece sent twice or out of order does not compare equal. */
function patterned(length: number): Uint8Array {
  return new Uint8Array(length).map((_, i) => (i * 7 + (i >> 8)) & 0xff)
}

/** How many descriptors this process has open on `path`, from /proc: Linux only. */
async function openHere(path: string): Promise<number> {
  let count = 0
  for (const fd of await fs.readdir('/proc/self/fd')) {
    if ((await fs.readlink(`/proc/self/fd/${fd}`).catch(() => '')) === path) count++
  }
  return count
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

test('fileBody: the file comes in pieces as it is read, never as one piece, and whole', async () => {
  await inTempDir(async (dir) => {
    const bytes = patterned(1024 * 1024)
    await fs.writeFile(`${dir}/clip.mp4`, bytes)
    const body = await fileBody(`${dir}/clip.mp4`)
    assert(body, 'a file is there')
    assertEquals(body.stat.size, bytes.byteLength)
    const chunks: Uint8Array[] = []
    for await (const chunk of body.stream()) chunks.push(chunk)
    assert(chunks.length > 1 && chunks.every((chunk) => chunk.byteLength < bytes.byteLength), `${chunks.length} pieces`)
    assertEquals(Buffer.concat(chunks).equals(bytes), true, 'every byte, in order')
    // A second stream reads it again from the start.
    let again = 0
    for await (const chunk of body.stream()) again += chunk.byteLength
    assertEquals(again, bytes.byteLength)
  })
})

test('fileBody: an empty file is an empty body', async () => {
  await inTempDir(async (dir) => {
    await fs.writeFile(`${dir}/clip.mp4`, '')
    const body = await fileBody(`${dir}/clip.mp4`)
    assert(body)
    assertEquals(new Uint8Array(await new Response(body.stream()).arrayBuffer()).byteLength, 0)
  })
})

test('fileBody: no file, or a folder, is null', async () => {
  await inTempDir(async (dir) => {
    await fs.mkdir(`${dir}/folder.mp4`)
    assertEquals(await fileBody(`${dir}/missing.mp4`), null)
    assertEquals(await fileBody(`${dir}/folder.mp4`), null)
  })
})

test('fileBody: a file replaced before the first read fails the read instead of being sent', async () => {
  await inTempDir(async (dir) => {
    await fs.writeFile(`${dir}/cloud.ply`, new Uint8Array(4096).fill(1))
    const body = await fileBody(`${dir}/cloud.ply`)
    assert(body)
    // As a writer replaces a file: beside it, then renamed over it. Same size, other bytes.
    await fs.writeFile(`${dir}/cloud.ply.tmp`, new Uint8Array(4096).fill(2))
    await fs.rename(`${dir}/cloud.ply.tmp`, `${dir}/cloud.ply`)
    let failed = false
    try {
      for await (const chunk of body.stream()) assert(chunk.every((byte) => byte === 1), 'none of the new bytes is sent')
    } catch {
      failed = true
    }
    assert(failed, 'the read fails')
  })
})

test('fileBody: a file that grows while it is read sends no byte past the size its headers state', async () => {
  await inTempDir(async (dir) => {
    const bytes = patterned(4 * 1024 * 1024)
    await fs.writeFile(`${dir}/cloud.ply`, bytes)
    const body = await fileBody(`${dir}/cloud.ply`)
    assert(body)
    const reader = body.stream().getReader()
    const chunks: Uint8Array[] = []
    const first = await reader.read()
    assert(!first.done)
    chunks.push(first.value)
    // Written to while it is sent. A file that changed under a body fails it (see the rewrite case below).
    await fs.appendFile(`${dir}/cloud.ply`, new Uint8Array(1024 * 1024).fill(9))
    let failed = false
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value)
    } catch {
      failed = true
    }
    const sent = Buffer.concat(chunks)
    assert(sent.byteLength < bytes.byteLength, `${sent.byteLength} bytes sent, short of the ${bytes.byteLength} stated`)
    assertEquals(sent.equals(bytes.subarray(0, sent.byteLength)), true, 'only bytes the size covered')
    assert(failed, 'the read fails')
  })
})

test('fileBody: a file cut short while it is read fails the read rather than ending early', async () => {
  await inTempDir(async (dir) => {
    await fs.writeFile(`${dir}/cloud.ply`, patterned(4 * 1024 * 1024))
    const body = await fileBody(`${dir}/cloud.ply`)
    assert(body)
    const reader = body.stream().getReader()
    assert(!(await reader.read()).done)
    await fs.truncate(`${dir}/cloud.ply`, 128 * 1024)
    let failed = false
    try {
      while (!(await reader.read()).done) { /* drain what was read before the cut */ }
    } catch {
      failed = true
    }
    assert(failed, 'a body shorter than its Content-Length fails, so the client sees a broken transfer')
  })
})

test('fileBody: a file rewritten in place while a slow reader waits fails the read before its last bytes', async () => {
  await inTempDir(async (dir) => {
    const size = 4 * 1024 * 1024
    await fs.writeFile(`${dir}/cloud.ply`, new Uint8Array(size).fill(1))
    const body = await fileBody(`${dir}/cloud.ply`)
    assert(body)
    const reader = body.stream().getReader()
    let received = (await reader.read()).value?.byteLength ?? 0
    // A slow client: the read stream fills what it buffers ahead and waits.
    await new Promise((resolve) => setTimeout(resolve, 300))
    // The LingBot worker's rerun: the same file truncated and written again, here to the same size with other bytes.
    await fs.writeFile(`${dir}/cloud.ply`, new Uint8Array(size).fill(2))
    let failed = false
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) received += next.value.byteLength
    } catch {
      failed = true
    }
    assert(failed, 'a body made of two versions of the file fails')
    assert(received < size, `the last bytes are held back, so the transfer is short of its Content-Length (${received} of ${size})`)
  })
})

test('fileBody: the file is opened at the first read, and a cancelled body closes it', { skip: process.platform === 'linux' ? false : 'reads /proc' }, async () => {
  await inTempDir(async (dir) => {
    const path = `${dir}/clip.mp4`
    await fs.writeFile(path, new Uint8Array(4 * 1024 * 1024))
    const body = await fileBody(path)
    assert(body)
    // A body nothing reads, as Hono leaves the one it made for a HEAD.
    const unread = body.stream()
    await settle()
    assertEquals(await openHere(path), 0, 'a body that is not read holds no file open')
    const reader = body.stream().getReader()
    await reader.read()
    assertEquals(await openHere(path), 1, 'reading opens it')
    await reader.cancel()
    await settle()
    assertEquals(await openHere(path), 0, 'cancelling closes it')
    // A body read to its end closes its file too.
    for await (const _ of body.stream()) { /* read it all */ }
    await settle()
    assertEquals(await openHere(path), 0, 'a finished body holds no file open')
    assert(unread instanceof ReadableStream)
  })
})
