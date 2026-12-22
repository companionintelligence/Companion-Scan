/**
 * A person clip asked for whole and a LingBot point cloud are sent as they are read from disk. A request holds no copy
 * of the file.
 *
 * GET /sessions/:id/clip/:file answered a request with no Range, or with one it ignores, by reading the whole clip into
 * memory first. GET /sessions/:id/lingbot-map.point-cloud.ply did the same on every request. Each case here runs the
 * real server, holds several downloads open after their first bytes and reads from /proc what the server has read from
 * disk and holds in memory. /proc is Linux's, so those cases run on Linux only.
 *
 * The clip's ranged answers stay as they were: http_range.test.ts and wp-a-range_cap.test.ts cover them in detail.
 * The third case here checks them through the route. The fourth checks that a HEAD of a splat sidecar or of a video in
 * the app bundle, which go out through the same reading, leaves no file open.
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'

const LINUX_ONLY = process.platform === 'linux' ? false : 'reads the server process from /proc'
const MIB = 1024 * 1024
/** Large beside what one download should hold, small enough to write quickly. */
const SIZE = 64 * MIB
const DOWNLOADS = 6
const SESSION = 'sess-streamed-clip'
const CLIP = `/sessions/${SESSION}/clip/clip.mp4`
const CLOUD = `/sessions/${SESSION}/lingbot-map.point-cloud.ply`

/** SIZE bytes that differ along the file, so a body in the wrong order or from the wrong place does not compare equal. */
function bigBytes(seed: number): Buffer {
  const bytes = Buffer.alloc(SIZE)
  for (let i = 0; i < SIZE; i += 4) bytes.writeUInt32LE((i * 2654435761 + seed) >>> 0, i)
  return bytes
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** What the server process has read from files and sockets so far and the memory it holds now. */
async function held(pid: number): Promise<{ read: number; rss: number }> {
  const io = await fs.readFile(`/proc/${pid}/io`, 'utf8')
  const status = await fs.readFile(`/proc/${pid}/status`, 'utf8')
  return {
    read: Number(/^rchar:\s+(\d+)/m.exec(io)?.[1]),
    rss: Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]) * 1024,
  }
}

/** How many of the server's open descriptors are on `path`. */
async function openOn(pid: number, path: string): Promise<number> {
  let count = 0
  for (const fd of await fs.readdir(`/proc/${pid}/fd`)) {
    const target = await fs.readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')
    if (target === path) count++
  }
  return count
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 500))

/** One whole download: its status, its headers and the sha256 of its body, read as it arrives. */
async function download(server: RunningServer, path: string, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers })
  const hash = createHash('sha256')
  let length = 0
  for await (const chunk of res.body!) {
    hash.update(chunk)
    length += chunk.byteLength
  }
  return { status: res.status, headers: res.headers, length, sha256: hash.digest('hex') }
}

/**
 * Starts DOWNLOADS GETs of `path`, each with the next of `ranges` as its Range header (none for '') and reads only the
 * first chunk of each, as a slow client does. Checks what the server read and holds for them, then lets them go and
 * checks that the server closed the file for each.
 */
async function checkHeld(server: RunningServer, path: string, file: string, ranges: string[], what: string): Promise<void> {
  const before = await held(server.pid)
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = []
  try {
    for (let i = 0; i < DOWNLOADS; i++) {
      const range = ranges[i % ranges.length]
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: range ? { range } : {} })
      assertEquals(res.status, 200, `${path} with Range ${JSON.stringify(range)}`)
      const reader = res.body!.getReader()
      readers.push(reader)
      const first = await reader.read()
      assert(!first.done && first.value.byteLength > 0, 'the first bytes arrive')
    }
    await settle()
    const during = await held(server.pid)
    // Streamed, each download has read about what the sockets between the two sides hold: a few MiB on loopback. Read
    // whole first, each read all SIZE bytes and held them until they were sent.
    const read = during.read - before.read
    assert(read < DOWNLOADS * SIZE / 2, `${DOWNLOADS} slow downloads of ${what} read ${read / MIB} MiB from disk, half a copy each or more`)
    const grew = during.rss - before.rss
    assert(grew < DOWNLOADS * SIZE / 4, `${DOWNLOADS} slow downloads of ${what} grew the server by ${grew / MIB} MiB`)
  } finally {
    await Promise.all(readers.map((reader) => reader.cancel()))
  }
  await settle()
  assertEquals(await openOn(server.pid, file), 0, `the downloads of ${what} that went away left it open`)
}

/**
 * Five HEADs of `path`. Hono answers one by running the GET and dropping its body unread: that body must read none of
 * the file and hold none of it open. Returns the last answer's headers.
 */
async function checkHeads(server: RunningServer, path: string, file: string, what: string): Promise<Headers> {
  const before = await held(server.pid)
  let headers = new Headers()
  for (let i = 0; i < 5; i++) {
    const head = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'HEAD' })
    assertEquals(head.status, 200, `HEAD ${path}`)
    await head.arrayBuffer()
    headers = head.headers
  }
  await settle()
  const read = (await held(server.pid)).read - before.read
  assert(read < SIZE, `five HEADs of ${what} read ${read / MIB} MiB from disk`)
  assertEquals(await openOn(server.pid, file), 0, `HEAD of ${what} left it open`)
  return headers
}

async function startWithFiles(clip: Uint8Array, cloud: Uint8Array): Promise<RunningServer> {
  return await startServer({}, async ({ sessionsDir }) => {
    await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, captureKind: 'person' }))
    await fs.writeFile(`${sessionsDir}/${SESSION}/clip.mp4`, clip)
    await fs.writeFile(`${sessionsDir}/${SESSION}/lingbot-map.point-cloud.ply`, cloud)
  })
}

test('a person clip asked for with no Range, or one that is ignored, is sent as it is read and holds no copy', { skip: LINUX_ONLY }, async () => {
  const bytes = bigBytes(1)
  const server = await startWithFiles(bytes, new Uint8Array(16))
  const file = `${await fs.realpath(server.sessionsDir)}/${SESSION}/clip.mp4`
  try {
    // A malformed header, another unit and a multi-range are all ignored, as the HTTP spec has it: the whole clip in a 200.
    for (const range of ['', 'bytes=abc', 'items=0-9', 'bytes=0-1,4-5']) {
      const whole = await download(server, CLIP, range ? { range } : {})
      const label = `${CLIP} with Range ${JSON.stringify(range)}`
      assertEquals(whole.status, 200, `${label}\n${server.log()}`)
      assertEquals([whole.length, whole.sha256], [SIZE, sha256(bytes)], `${label}: every byte, in order`)
      assertEquals(whole.headers.get('content-length'), String(SIZE), label)
      assertEquals(whole.headers.get('content-type'), 'video/mp4', label)
      assertEquals(whole.headers.get('accept-ranges'), 'bytes', label)
      assertEquals(whole.headers.get('cache-control'), 'private, max-age=300', label)
      assertEquals(whole.headers.get('content-range'), null, label)
    }
    await checkHeld(server, CLIP, file, ['', 'bytes=abc'], 'a 64 MiB clip')
    const head = await checkHeads(server, CLIP, file, 'the clip')
    assertEquals(head.get('content-length'), String(SIZE), 'a HEAD says how long the GET is')
  } finally {
    await server.stop()
  }
})

test('a LingBot point cloud is sent as it is read with the headers it had and holds no copy', { skip: LINUX_ONLY }, async () => {
  const bytes = bigBytes(2)
  const server = await startWithFiles(new Uint8Array(16), bytes)
  const file = `${await fs.realpath(server.sessionsDir)}/${SESSION}/lingbot-map.point-cloud.ply`
  try {
    const whole = await download(server, CLOUD)
    assertEquals(whole.status, 200, server.log())
    assertEquals([whole.length, whole.sha256], [SIZE, sha256(bytes)], 'every byte, in order')
    assertEquals(whole.headers.get('content-length'), String(SIZE))
    assertEquals(whole.headers.get('content-type'), 'application/octet-stream')
    assertEquals(whole.headers.get('cache-control'), 'private, max-age=300')
    // As before: no Range is offered here, so one is ignored and the whole cloud comes back.
    const ranged = await download(server, CLOUD, { range: 'bytes=0-9' })
    assertEquals([ranged.status, ranged.length, ranged.headers.get('content-range')], [200, SIZE, null], 'with a Range')
    assertEquals(whole.headers.get('accept-ranges'), null)

    await checkHeld(server, CLOUD, file, [''], 'a 64 MiB cloud')
    const head = await checkHeads(server, CLOUD, file, 'the cloud')
    assertEquals(head.get('content-length'), String(SIZE), 'a HEAD says how long the GET is')
  } finally {
    await server.stop()
  }
})

test('the clip and the cloud: a Range on the clip, a missing file and a degenerate cloud are answered as before', async () => {
  const clip = new Uint8Array(20 * MIB).map((_, i) => (i * 13 + (i >> 10)) & 0xff)
  const server = await startWithFiles(clip, new Uint8Array(32).fill(7))
  const sessionPath = `${server.sessionsDir}/${SESSION}`
  try {
    const part = await server.get(CLIP, { headers: { range: 'bytes=0-3' } })
    assertEquals(part.status, 206, server.log())
    assertEquals(part.body, clip.subarray(0, 4))
    assertEquals(part.headers.get('content-range'), `bytes 0-3/${clip.byteLength}`)
    assertEquals(part.headers.get('content-length'), '4')
    assertEquals(part.headers.get('content-type'), 'video/mp4')
    assertEquals(part.headers.get('cache-control'), 'private, max-age=300')

    // An open-ended range gets the 8 MiB cap and says so.
    const capped = await server.get(CLIP, { headers: { range: 'bytes=0-' } })
    assertEquals(capped.status, 206)
    assertEquals(capped.headers.get('content-range'), `bytes 0-${8 * MIB - 1}/${clip.byteLength}`)
    assertEquals(capped.body, clip.subarray(0, 8 * MIB))

    const tail = await server.get(CLIP, { headers: { range: 'bytes=-10' } })
    assertEquals(tail.status, 206)
    assertEquals(tail.body, clip.subarray(clip.byteLength - 10))

    const past = await server.get(CLIP, { headers: { range: `bytes=${clip.byteLength}-` } })
    assertEquals(past.status, 416)
    assertEquals(past.headers.get('content-range'), `bytes */${clip.byteLength}`)

    // No clip, or a folder where it would be, is a 404 as it was.
    assertEquals((await server.get(`/sessions/${SESSION}/clip/clip.webm`)).status, 404)
    await fs.mkdir(`${sessionPath}/clip.webm`)
    const folder = await server.get(`/sessions/${SESSION}/clip/clip.webm`)
    assertEquals([folder.status, folder.json<{ error: string }>().error], [404, 'Not found'])

    // A cloud the quality verdict calls degenerate is refused before any of it is read.
    await fs.writeFile(`${sessionPath}/lingbot-map.manifest.json`, JSON.stringify({ quality: { degenerate: true, reasons: ['too-few-points'] } }))
    assertEquals((await server.get(CLOUD)).status, 409)
    await fs.rm(`${sessionPath}/lingbot-map.manifest.json`)
    const cloud = await server.get(CLOUD)
    assertEquals([cloud.status, cloud.body], [200, new Uint8Array(32).fill(7)])
    await fs.rm(`${sessionPath}/lingbot-map.point-cloud.ply`)
    const missing = await server.get(CLOUD)
    assertEquals([missing.status, missing.json<{ error: string }>().error], [404, 'Artifact not found'])
  } finally {
    await server.stop()
  }
})

test('HEADs of a splat sidecar and of a video in the app bundle hold no file open', { skip: LINUX_ONLY }, async () => {
  const bytes = new Uint8Array(4 * MIB).map((_, i) => i & 0xff)
  const server = await startServer({}, async ({ root, scansDir }) => {
    await fs.writeFile(`${scansDir}/room.splat.ply`, bytes)
    // The bundle the server serves after its routes (STATIC_DIR), whose videos go out as the splats do.
    await fs.mkdir(`${root}/no-static-bundle`, { recursive: true })
    await fs.writeFile(`${root}/no-static-bundle/nerf.mp4`, bytes)
  })
  const root = await fs.realpath(server.root)
  try {
    for (const [path, file] of [['/scans/room.splat.ply', `${root}/scans/room.splat.ply`], ['/nerf.mp4', `${root}/no-static-bundle/nerf.mp4`]]) {
      // Hono answers a HEAD by running the GET and dropping its body unread.
      for (let i = 0; i < 5; i++) {
        const head = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'HEAD' })
        assertEquals([head.status, head.headers.get('content-length')], [200, String(bytes.byteLength)], `HEAD ${path}\n${server.log()}`)
        await head.arrayBuffer()
      }
      await settle()
      assertEquals(await openOn(server.pid, file), 0, `five HEADs of ${path} left it open`)
      const whole = await download(server, path)
      assertEquals([whole.status, whole.length, whole.sha256], [200, bytes.byteLength, sha256(bytes)], `GET ${path}`)
      const part = await server.get(path, { headers: { range: 'bytes=0-99' } })
      assertEquals([part.status, part.body], [206, bytes.subarray(0, 100)], `${path} with a Range`)
    }
  } finally {
    await server.stop()
  }
})
