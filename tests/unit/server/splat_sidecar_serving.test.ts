/**
 * A splat's binary sidecars are served with Range, ETag and Last-Modified, and a whole-file GET streams.
 *
 * Before this, every `/scans/<base>.splat.ply` (and `.compressed.ply`, `.sog`) was read whole into memory and sent in
 * one piece, with no way to ask for part of it. A viewer that has a 1 GiB splat open then holds about 2 GiB of buffers
 * on a small appliance. These cases run the real server: the splat is written beside the scan, then fetched.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { startServer } from './server_core_harness.ts'

const SPLAT = Buffer.from(Array.from({ length: 65536 }, (_, i) => (i * 31 + 7) & 0xff))

test('a splat sidecar is served with Range, ETag and Last-Modified, and a whole-file GET is complete', async (t) => {
  const server = await startServer({}, async (dirs) => {
    await fs.writeFile(`${dirs.scansDir}/1_scan.splat.ply`, SPLAT)
  })
  try {
    let etag = ''

    await t.test('a whole-file GET returns every byte with its length and validators', async () => {
      const reply = await server.get('/scans/1_scan.splat.ply')
      assertEquals(reply.status, 200)
      assertEquals(reply.headers.get('accept-ranges'), 'bytes', 'the server says it can serve ranges')
      assertEquals(reply.headers.get('content-length'), String(SPLAT.length))
      assert(Buffer.from(reply.body).equals(SPLAT), 'the bytes are the file')
      etag = reply.headers.get('etag') ?? ''
      assert(etag.length > 0, 'an ETag is sent')
      assert(reply.headers.get('last-modified'), 'a Last-Modified is sent')
      assertEquals(reply.headers.get('cache-control'), 'private, no-cache', 'a browser revalidates, so a replaced file is never read from its own copy')
    })

    await t.test('a Range gets exactly that part, with its Content-Range', async () => {
      const reply = await server.get('/scans/1_scan.splat.ply', { headers: { range: 'bytes=10-19' } })
      assertEquals(reply.status, 206)
      assertEquals(reply.headers.get('content-range'), `bytes 10-19/${SPLAT.length}`)
      assertEquals(reply.headers.get('content-length'), '10')
      assert(Buffer.from(reply.body).equals(SPLAT.subarray(10, 20)), 'the ten bytes asked for')
    })

    await t.test('a Range that starts past the end is refused with 416 and the size', async () => {
      const reply = await server.get('/scans/1_scan.splat.ply', { headers: { range: `bytes=${SPLAT.length + 5}-` } })
      assertEquals(reply.status, 416)
      assertEquals(reply.headers.get('content-range'), `bytes */${SPLAT.length}`)
    })

    await t.test('a GET that names the current ETag is answered 304 with no body', async () => {
      const reply = await server.get('/scans/1_scan.splat.ply', { headers: { 'if-none-match': etag } })
      assertEquals(reply.status, 304)
      assertEquals(reply.body.byteLength, 0)
    })
  } finally {
    await server.stop()
  }
})
