/**
 * A scan's GLB and a Place's export are sent as they are read from disk, and a download holds no copy of the file.
 *
 * GET /scans/<scan>.glb, GET /worlds/:slug/scans/<scan>.glb and GET /worlds/:slug/export.glb each read the whole file into
 * memory before they sent a byte, and the export was hashed whole on every request as well. So did a scan's room model,
 * an interactive asset's GLB and a 4D sequence's frames. Thirty slow downloads of one
 * 201 MB scan by a view link held about 6.5 GB. Each case here runs the real server, holds several downloads open after
 * their first bytes, and reads from /proc what the server has read from disk and holds in memory. /proc is Linux's, so
 * the cases run on Linux only.
 *
 * Range and ETag on these routes stay as they were: none. A splat sidecar's Range and ETag are splat_sidecar_serving.test.ts.
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { pointsScanDocument, writeGlb } from './layers_fixture.ts'
import { type RunningServer, startServer, waitForJob } from './server_core_harness.ts'

const LINUX_ONLY = process.platform === 'linux' ? false : 'reads the server process from /proc'
const MIB = 1024 * 1024
/** Large beside what one download should hold, small enough to write quickly. */
const SIZE = 64 * MIB
const DOWNLOADS = 6
const BIG = '1700000000201_big.glb'
const SPLAT = '1700000000201_big.splat.ply'
const ROOM = '1700000000202_room.glb'

/** SIZE bytes that differ along the file, so a body in the wrong order or from the wrong place does not compare equal. */
function bigBytes(seed: number): Buffer {
  const bytes = Buffer.alloc(SIZE)
  for (let i = 0; i < SIZE; i += 4) bytes.writeUInt32LE((i * 2654435761 + seed) >>> 0, i)
  return bytes
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** What the server process has read from files and sockets so far, and the memory it holds now. */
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

/**
 * Starts DOWNLOADS GETs of each path in turn and reads only the first chunk of each, as a slow client does. Returns their
 * readers, still open.
 */
async function slowDownloads(server: RunningServer, paths: string[]): Promise<ReadableStreamDefaultReader<Uint8Array>[]> {
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = []
  for (let i = 0; i < DOWNLOADS; i++) {
    const res = await fetch(`http://127.0.0.1:${server.port}${paths[i % paths.length]}`)
    assertEquals(res.status, 200, paths[i % paths.length])
    const reader = res.body!.getReader()
    const first = await reader.read()
    assert(!first.done && first.value.byteLength > 0, 'the first bytes arrive')
    readers.push(reader)
  }
  return readers
}

/**
 * Holds the downloads of `file` open and checks what the server read and holds for them, then lets them go and checks
 * that the server closed the file for each.
 */
async function checkHeld(server: RunningServer, paths: string[], file: string, what: string): Promise<void> {
  const before = await held(server.pid)
  const readers = await slowDownloads(server, paths)
  await settle()
  const during = await held(server.pid)
  try {
    // Streamed, each download has read about what the sockets between the two sides hold: 3 to 4 MiB on loopback here,
    // more where the buffers are tuned up. Read whole first, each read all SIZE bytes and held them.
    const grew = during.rss - before.rss
    assert(grew < DOWNLOADS * SIZE / 4, `${DOWNLOADS} slow downloads of ${what} grew the server by ${grew / MIB} MiB`)
    const read = during.read - before.read
    assert(read < DOWNLOADS * SIZE / 2, `${DOWNLOADS} slow downloads of ${what} read ${read / MIB} MiB from disk, half a copy each or more`)
  } finally {
    await Promise.all(readers.map((reader) => reader.cancel()))
  }
  await settle()
  assertEquals(await openOn(server.pid, file), 0, `the downloads of ${what} that went away left it open`)
}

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

test('a scan\'s GLB: slow downloads hold no copy of it each, and the answer is the one it was', { skip: LINUX_ONLY }, async () => {
  const bytes = bigBytes(1)
  const server = await startServer({}, async (dirs) => {
    await fs.writeFile(`${dirs.scansDir}/${BIG}`, bytes)
    await fs.writeFile(`${dirs.scansDir}/${SPLAT}`, bytes.subarray(0, MIB))
  })
  try {
    assertEquals((await server.get('/worlds/default')).status, 200)
    const paths = [`/scans/${BIG}`, `/worlds/default/scans/${BIG}`]
    for (const path of paths) {
      const whole = await download(server, path)
      assertEquals(whole.status, 200, path)
      assertEquals([whole.length, whole.sha256], [SIZE, sha256(bytes)], `${path}: every byte, in order`)
      assertEquals(whole.headers.get('content-length'), String(SIZE), path)
      assertEquals(whole.headers.get('content-type'), 'model/gltf-binary', path)
      assertEquals(whole.headers.get('content-disposition'), `attachment; filename="${BIG}"`, path)
      assertEquals(whole.headers.get('cache-control'), 'private, no-store', path)
      // As before: a Range is not served here, so it is ignored and the whole file comes back, with no validator.
      const ranged = await download(server, path, { range: 'bytes=0-9' })
      assertEquals([ranged.status, ranged.length, ranged.headers.get('content-range')], [200, SIZE, null], `${path} with a Range`)
      assertEquals([whole.headers.get('accept-ranges'), whole.headers.get('etag')], [null, null], path)
    }
    await checkHeld(server, paths, `${server.scansDir}/${BIG}`, 'a 64 MiB scan')

    // A HEAD runs the GET and sends no body. The body it made is never read, and must hold no file open.
    for (const path of [...paths, `/scans/${SPLAT}`]) {
      for (let i = 0; i < 5; i++) {
        const head = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'HEAD' })
        assertEquals(head.status, 200, `HEAD ${path}`)
        await head.arrayBuffer()
      }
    }
    await settle()
    assertEquals(await openOn(server.pid, `${server.scansDir}/${BIG}`), 0, 'HEAD of the scan left it open')
    assertEquals(await openOn(server.pid, `${server.scansDir}/${SPLAT}`), 0, 'HEAD of the splat left it open')
  } finally {
    await server.stop()
  }
})

test('a scan\'s room model, an asset\'s GLB and a sequence frame: slow downloads hold no copy each', { skip: LINUX_ONLY }, async () => {
  const bytes = bigBytes(3)
  // The files beside a scan that run large: the room model (to 96 MiB), an interactive asset's GLB (to the scan upload
  // cap) and a frame of a person's 4D sequence, which a Place's view link reaches too.
  const base = BIG.slice(0, -'.glb'.length)
  const files = {
    room: `${base}.room-model.bin`,
    asset: `${base}.interactive/job-1700000000201-0123abcd.glb`,
    frame: `${base}.4d/frame-00001.ply`,
  }
  const server = await startServer({}, async (dirs) => {
    await fs.writeFile(`${dirs.scansDir}/${BIG}`, bytes.subarray(0, MIB))
    for (const file of Object.values(files)) {
      await fs.mkdir(`${dirs.scansDir}/${file}`.replace(/\/[^/]+$/, ''), { recursive: true })
      await fs.writeFile(`${dirs.scansDir}/${file}`, bytes)
    }
  })
  try {
    assertEquals((await server.get('/worlds/default')).status, 200)
    const served: Array<[string[], string, string, string]> = [
      [[`/scans/${BIG}/room.glb`], files.room, 'model/gltf-binary', 'a 64 MiB room model'],
      [[`/scans/${files.asset}`], files.asset, 'model/gltf-binary', 'a 64 MiB asset'],
      [[`/scans/${files.frame}`, `/worlds/default/scans/${files.frame}`], files.frame, 'application/octet-stream', 'a 64 MiB frame'],
    ]
    for (const [paths, file, type, what] of served) {
      for (const path of paths) {
        const whole = await download(server, path)
        assertEquals(whole.status, 200, path)
        assertEquals([whole.length, whole.sha256], [SIZE, sha256(bytes)], `${path}: every byte, in order`)
        assertEquals(whole.headers.get('content-length'), String(SIZE), path)
        assertEquals(whole.headers.get('content-type'), type, path)
        const head = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'HEAD' })
        assertEquals([head.status, head.headers.get('content-length')], [200, String(SIZE)], `HEAD ${path}`)
        await head.arrayBuffer()
      }
      await checkHeld(server, paths, `${server.scansDir}/${file}`, what)
    }
  } finally {
    await server.stop()
  }
})

test('a Place\'s export: slow downloads hold no copy of it each, and it is hashed once, not on every request', { skip: LINUX_ONLY }, async () => {
  const server = await startServer({}, async (dirs) => {
    await fs.writeFile(`${dirs.scansDir}/${ROOM}`, await writeGlb(pointsScanDocument(8)))
    await fs.writeFile(`${dirs.scansDir}/${ROOM.replace('.glb', '.json')}`, JSON.stringify({ name: 'Room', pointCount: 8 }))
  })
  try {
    assertEquals((await server.get('/worlds/default')).status, 200)
    const queued = await server.post('/worlds/default/jobs', { type: 'export-world' })
    assertEquals(queued.status, 202, `${queued.text}\n${server.log()}`)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId)
    assertEquals(job.status, 'completed', `${JSON.stringify(job)}\n${server.log()}`)

    // The export the job wrote is a few KiB. A large Place's is put in its place, as the job writes it (beside it, then
    // renamed over it), and its record is given that file's hash, so the route serves it as that job's build.
    const exportPath = `${server.worldsDir}/default.world.glb`
    const replace = async (bytes: Uint8Array) => {
      await fs.writeFile(`${exportPath}.tmp`, bytes)
      await fs.rename(`${exportPath}.tmp`, exportPath)
    }
    const large = bigBytes(2)
    await replace(large)
    const worldFile = `${server.worldsDir}/default.json`
    const saved = JSON.parse(await fs.readFile(worldFile, 'utf8'))
    const metadata = saved.jobs.find((item: { jobId: string }) => item.jobId === job.jobId).artifacts[0].metadata
    metadata.sha256 = sha256(large)
    metadata.bytes = SIZE
    await fs.writeFile(worldFile, JSON.stringify(saved))

    const path = '/worlds/default/export.glb'
    // The first request reads the file once to check it against its record. Ten more read none of it.
    const head = async () => {
      const reply = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'HEAD' })
      await reply.arrayBuffer()
      return reply
    }
    const first = await head()
    assertEquals(first.status, 200, server.log())
    const before = await held(server.pid)
    for (let i = 0; i < 10; i++) assertEquals((await head()).status, 200)
    const after = await held(server.pid)
    assert(after.read - before.read < SIZE, `ten requests for the checked export read ${(after.read - before.read) / MIB} MiB from disk`)
    // It now says, as the body is no longer measured by the server's HTTP layer.
    assertEquals(first.headers.get('content-length'), String(SIZE), 'a HEAD says how long the GET is')
    assertEquals(await openOn(server.pid, exportPath), 0, 'HEAD of the export left it open')

    await checkHeld(server, [path], exportPath, 'a 64 MiB export')

    const whole = await download(server, path)
    assertEquals(whole.status, 200)
    assertEquals([whole.length, whole.sha256], [SIZE, sha256(large)], 'every byte, in order')
    assertEquals(whole.headers.get('content-length'), String(SIZE))
    assertEquals(whole.headers.get('content-type'), 'model/gltf-binary')
    assertEquals(whole.headers.get('content-disposition'), 'attachment; filename="default.world.glb"')
    assertEquals(whole.headers.get('cache-control'), 'private, no-store')
    assertEquals([whole.headers.get('accept-ranges'), whole.headers.get('etag')], [null, null])

    // What the hash is kept against changes with the file: other bytes of the same size are refused as before.
    const other = Buffer.from(large)
    other[SIZE - 1] ^= 1
    await replace(other)
    const replaced = await server.get(path)
    assertEquals(replaced.status, 409, replaced.text.slice(0, 200))
    assertEquals(replaced.json<{ error: string }>().error, 'Another export replaced this file. Build the Place again.')
  } finally {
    await server.stop()
  }
})
