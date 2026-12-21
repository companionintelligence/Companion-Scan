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

/** How many descriptors this process has open on `path`, from /proc: Linux only. */
async function openHere(path: string): Promise<number> {
  let count = 0
  for (const fd of await fs.readdir('/proc/self/fd')) {
    if ((await fs.readlink(`/proc/self/fd/${fd}`).catch(() => '')) === path) count++
  }
  return count
}

test('fileBody: the file comes in pieces as it is read, never as one piece, and whole', async () => {
  const dir = await makeTempDir({ prefix: 'file-body-' })
  try {
    const bytes = new Uint8Array(1024 * 1024).map((_, i) => (i * 7) & 0xff)
    await fs.writeFile(`${dir}/scan.glb`, bytes)
    const body = await fileBody(`${dir}/scan.glb`)
    assert(body, 'a file is there')
    assertEquals(body.stat.size, bytes.byteLength)
    const chunks: Uint8Array[] = []
    for await (const chunk of body.stream()) chunks.push(chunk)
    assert(chunks.length > 1 && chunks.every((chunk) => chunk.byteLength < bytes.byteLength), `${chunks.length} pieces`)
    assertEquals(Buffer.concat(chunks).equals(bytes), true, 'every byte, in order')
    // A second stream reads it again from the start: the export route hashes one and sends the other.
    let again = 0
    for await (const chunk of body.stream()) again += chunk.byteLength
    assertEquals(again, bytes.byteLength)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('fileBody: no file, or a folder, is null', async () => {
  const dir = await makeTempDir({ prefix: 'file-body-' })
  try {
    await fs.mkdir(`${dir}/folder.glb`)
    assertEquals(await fileBody(`${dir}/missing.glb`), null)
    assertEquals(await fileBody(`${dir}/folder.glb`), null)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('fileBody: a file replaced before the first read fails the read instead of being sent', async () => {
  const dir = await makeTempDir({ prefix: 'file-body-' })
  try {
    await fs.writeFile(`${dir}/scan.glb`, new Uint8Array(4096).fill(1))
    const body = await fileBody(`${dir}/scan.glb`)
    assert(body)
    // As a writer replaces a file: beside it, then renamed over it. Same size, other bytes.
    await fs.writeFile(`${dir}/scan.glb.tmp`, new Uint8Array(4096).fill(2))
    await fs.rename(`${dir}/scan.glb.tmp`, `${dir}/scan.glb`)
    let failed = false
    try {
      for await (const chunk of body.stream()) assert(chunk.every((byte) => byte === 1), 'none of the new bytes is sent')
    } catch {
      failed = true
    }
    assert(failed, 'the read fails')
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('fileBody: the file is opened at the first read, and a cancelled body closes it', { skip: process.platform === 'linux' ? false : 'reads /proc' }, async () => {
  const dir = await makeTempDir({ prefix: 'file-body-' })
  try {
    const path = `${await fs.realpath(dir)}/scan.glb`
    await fs.writeFile(path, new Uint8Array(4 * 1024 * 1024))
    const body = await fileBody(path)
    assert(body)
    // A body nothing reads, as Hono leaves the one it made for a HEAD.
    const unread = body.stream()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assertEquals(await openHere(path), 0, 'a body that is not read holds no file open')
    const reader = body.stream().getReader()
    await reader.read()
    assertEquals(await openHere(path), 1, 'reading opens it')
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assertEquals(await openHere(path), 0, 'cancelling closes it')
    assert(unread instanceof ReadableStream)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})
