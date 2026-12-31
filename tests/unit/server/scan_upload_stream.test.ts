/**
 * POST /upload-scan reads its body as it arrives (server/scan_upload_form.ts) on the running server: the scan file is
 * written to the scans folder's tmp while the body is still coming, so a large body is never parsed whole on the
 * server's one thread, as Response.formData() parsed it. The replies are the ones the route gave before: 413 past the
 * cap, 400 for a body with no file, and 500 for a body it cannot read, which the offline queue sends again (public/sw.js
 * drops a scan after most 4xx). Nothing is left in tmp. An upload named with an Idempotency-Key is hashed a slice at a
 * time, so the hash does not hold the thread either. Its repeat is still answered as stored.
 *
 *   node --test tests/unit/server/scan_upload_stream.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { type IncomingHttpHeaders, request } from 'node:http'
import { test } from 'node:test'
import { withGlbHeader } from './glb_header_bytes.ts'

const BOUNDARY = 'ScanUploadBoundary'
const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`
const encoder = new TextEncoder()

function filePartHead(field: string, filename: string): string {
  return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: model/gltf-binary\r\n\r\n`
}

function textPart(field: string, text: string): string {
  return `\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${text}`
}

const CLOSE = `\r\n--${BOUNDARY}--\r\n`
const RECORD_HASH_UPDATES = new URL('./record_hash_updates.mjs', import.meta.url).href

/** What the scans folder's tmp holds: the route's own upload files, and an ingest's. */
async function leftInTmp(server: RunningServer): Promise<string[]> {
  return await fs.readdir(`${server.scansDir}/tmp`).catch(() => [])
}

/**
 * POSTs `pieces` to /upload-scan with `headers`, one write each, and runs `between(index)` before each piece after the
 * first. Resolves with the reply.
 */
function rawUpload(
  server: RunningServer,
  headers: Record<string, string>,
  pieces: Array<string | Uint8Array>,
  between?: (index: number) => Promise<void>,
): Promise<{ status: number; text: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/upload-scan', headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, headers: res.headers }))
    })
    // A reply sent before the whole body was written (a refusal) may reset the connection under the last write.
    req.on('error', (error) => {
      if (!req.writableEnded) reject(error)
    })
    void (async () => {
      for (const [index, piece] of pieces.entries()) {
        if (index > 0 && between) await between(index)
        if (req.destroyed) return
        req.write(piece)
      }
      req.end()
    })()
  })
}

test('an upload is written to tmp while it arrives, stored byte for byte, and tmp is left empty', async () => {
  const server = await startServer()
  try {
    const glb = withGlbHeader(new Uint8Array(randomBytes(3_000_000)))
    let seen = 0
    const reply = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked' }, [
      filePartHead('file', 'streamed.glb'),
      glb.subarray(0, 1_000_000),
      glb.subarray(1_000_000),
      textPart('metadata', '{"scanName":"Streamed"}') + CLOSE,
    ], async (index) => {
      if (index !== 2) return
      // Held after the first megabyte: it is on disk already, all but the few bytes that could start a boundary, while the
      // rest of the body has not been sent.
      for (let n = 0; n < 200 && seen < 900_000; n++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        const names = (await leftInTmp(server)).filter((name) => name.startsWith('upload-scan-'))
        seen = names.length === 1 ? (await fs.stat(`${server.scansDir}/tmp/${names[0]}`)).size : 0
      }
    })
    assert(seen >= 900_000, `the first megabyte was in tmp before the rest was sent (${seen} bytes)\n${server.log()}`)
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    const { filename, size } = JSON.parse(reply.text) as { filename: string; size: number }
    assertEquals(size, glb.length)
    assertEquals(new Uint8Array(await fs.readFile(`${server.scansDir}/${filename}`)), glb, 'stored byte for byte')
    assertEquals(JSON.parse(await fs.readFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, 'utf8')), { scanName: 'Streamed' })
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('a scan with a very long name is stored under the start of it, with its details beside it, and one that fits keeps its name', async () => {
  const server = await startServer()
  try {
    const store = async (name: string): Promise<string> => {
      const form = new FormData()
      form.append('file', new Blob([withGlbHeader(new Uint8Array(randomBytes(100)))]), name)
      form.append('metadata', '{"scanName":"Named"}')
      const reply = await server.request('POST', '/upload-scan', { body: form })
      assertEquals(reply.status, 200, `${name.length} characters: ${reply.text}\n${server.log()}`)
      const { filename } = reply.json<{ filename: string }>()
      assertEquals((await fs.stat(`${server.scansDir}/${filename}`)).size, 100)
      assertEquals(JSON.parse(await fs.readFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, 'utf8')), { scanName: 'Named' })
      return filename.replace(/^\d+_/, '')
    }
    const start = 'k'.repeat(119)
    assertEquals(await store(`${start}.${'x'.repeat(180)}.glb`), `${start}.glb`, 'cut at a dot, which goes too')
    assertEquals(await store(`${'x'.repeat(251)}.glb`), `${'x'.repeat(120)}.glb`, 'the longest name a phone or a PC can give')
    assertEquals(await store(`${start}k.glb`), `${start}k.glb`)
  } finally {
    await server.stop()
  }
})

test('delete-all leaves an upload being taken, which is then stored', async () => {
  const server = await startServer()
  try {
    const glb = withGlbHeader(new Uint8Array(randomBytes(2_000_000)))
    let cleared = { status: 0, text: '' }
    let taking: string[] = []
    let leftThen: string[] = []
    const reply = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked' }, [
      filePartHead('file', 'taken.glb'),
      glb.subarray(0, 1_000_000),
      glb.subarray(1_000_000),
      textPart('metadata', '{}') + CLOSE,
    ], async (index) => {
      if (index !== 2) return
      for (let n = 0; n < 200 && (await leftInTmp(server)).length === 0; n++) await new Promise((resolve) => setTimeout(resolve, 25))
      taking = await leftInTmp(server)
      cleared = await server.request('DELETE', '/scans?confirm=delete-all')
      leftThen = await leftInTmp(server)
    })
    assertEquals(taking.length, 1, 'the upload was being written')
    assertEquals([cleared.status, leftThen], [200, taking], `delete-all left it: ${cleared.text}`)
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    const { filename } = JSON.parse(reply.text) as { filename: string }
    assertEquals(new Uint8Array(await fs.readFile(`${server.scansDir}/${filename}`)), glb, 'stored byte for byte')
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('deleting a walk with its scans waits for one that is still being taken, which is then not stored', async () => {
  const server = await startServer()
  try {
    const opened = await server.post('/sessions', {})
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json<{ sessionId: string }>()
    const asked: Array<{ status: number; text: string }> = []
    const glb = withGlbHeader(new Uint8Array(randomBytes(2_000_000)))
    // Named by its key as the web app and companion-unity name one, then by its metadata alone, which comes last.
    for (const key of [{ 'Idempotency-Key': `${sessionId}:scan-1-one` }, {}] as Array<Record<string, string>>) {
      const reply = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked', ...key }, [
        filePartHead('file', 'late.glb'),
        glb.subarray(0, 1_000_000),
        glb.subarray(1_000_000),
        textPart('metadata', JSON.stringify({ scanName: 'Late', sessionId })) + CLOSE,
      ], async (index) => {
        if (index !== 2) return
        for (let n = 0; n < 200 && (await leftInTmp(server)).length === 0; n++) await new Promise((resolve) => setTimeout(resolve, 25))
        asked.push(await server.request('DELETE', `/sessions/${sessionId}?withScans=1`))
      })
      assertEquals(asked.at(-1)?.status, 202, `the scan is still on its way: ${asked.at(-1)?.text}`)
      assertEquals([reply.status, (await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.glb'))], [410, []], reply.text)
      assertEquals(await leftInTmp(server), [])
      assertEquals((await server.request('DELETE', `/sessions/${sessionId}?withScans=1`)).status, 404, 'and asked again, all of it is gone')
    }
  } finally {
    await server.stop()
  }
})

test('a walk deleted with its scans as one is being stored leaves none of it, whichever of the two is first', async () => {
  const server = await startServer()
  try {
    const glb = withGlbHeader(new Uint8Array(randomBytes(12_000_000)))
    for (const wait of [0, 5, 15, 40, 80, 160]) {
      const { sessionId } = (await server.post('/sessions', {})).json<{ sessionId: string }>()
      let asked: Promise<{ status: number; text: string }> | null = null
      const reply = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked', 'Idempotency-Key': `${sessionId}:scan-${wait}` }, [
        filePartHead('file', 'late.glb'),
        glb,
        textPart('metadata', JSON.stringify({ sessionId })) + CLOSE,
      ], async (index) => {
        if (index !== 2) return
        asked = new Promise((resolve) => setTimeout(resolve, wait)).then(() => server.request('DELETE', `/sessions/${sessionId}?withScans=1`))
      })
      const deleted = await asked!
      // Stored before the deletion was asked for, or refused. Either way nothing of it is left once both have answered.
      assert([200, 410].includes(reply.status), `${wait} ms: ${reply.status} ${reply.text}`)
      // 404 too: the upload saw the mark first and had removed the scan and the walk before the deletion looked for them.
      assert([200, 202, 404].includes(deleted.status), `${wait} ms: ${deleted.status} ${deleted.text}`)
      for (let n = 0; n < 200 && (await server.request('DELETE', `/sessions/${sessionId}?withScans=1`)).status !== 404; n++) await new Promise((resolve) => setTimeout(resolve, 25))
      assertEquals((await fs.readdir(server.scansDir)).filter((name) => /\.(glb|json|part)$/.test(name)), [], `${wait} ms\n${server.log()}`)
    }
  } finally {
    await server.stop()
  }
})

test('the route answers as it did: 413 past the cap, 400 with no file, 500 for a body it cannot read', async () => {
  const server = await startServer({ UPLOAD_MAX_SCAN_BYTES: '200000' })
  try {
    const overCap = { error: 'scan exceeds 200000 bytes', maxBytes: 200000 }
    const big = new Uint8Array(randomBytes(300_000))
    const body = encoder.encode(filePartHead('file', 'big.glb'))
    const declared = await rawUpload(server, { 'Content-Type': MULTIPART, 'Content-Length': String(body.length + big.length + CLOSE.length) }, [body, big, CLOSE])
    assertEquals([declared.status, JSON.parse(declared.text)], [413, overCap], 'by its declared length')
    const chunked = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked' }, [body, big, CLOSE])
    assertEquals([chunked.status, JSON.parse(chunked.text)], [413, overCap], 'as it arrives')

    const missing = { error: 'Missing file field (expected .glb)' }
    const asText = await rawUpload(server, { 'Content-Type': MULTIPART }, [textPart('file', 'not a file').slice(2) + CLOSE])
    assertEquals([asText.status, JSON.parse(asText.text)], [400, missing], 'a file field sent as text')
    const form = await rawUpload(server, { 'Content-Type': 'application/x-www-form-urlencoded' }, ['metadata=%7B%7D'])
    assertEquals([form.status, JSON.parse(form.text)], [400, missing], 'a urlencoded form')

    const failed = { error: 'Internal server error' }
    const cut = await rawUpload(server, { 'Content-Type': MULTIPART, 'Transfer-Encoding': 'chunked' }, [body, big.subarray(0, 1000)])
    assertEquals([cut.status, JSON.parse(cut.text)], [500, failed], 'a body cut short is sent again, not dropped')
    const json = await rawUpload(server, { 'Content-Type': 'application/json' }, ['{}'])
    assertEquals([json.status, JSON.parse(json.text)], [500, failed], 'a body that is no form')
    assertEquals(await leftInTmp(server), [])
  } finally {
    await server.stop()
  }
})

test('an upload named with an Idempotency-Key is hashed a megabyte at most at a time while its repeat is still answered as stored', async () => {
  const megabyte = 1024 * 1024
  const server = await startServer({ NODE_OPTIONS: `--import=${RECORD_HASH_UPDATES}`, HASH_UPDATE_OVER: String(megabyte) })
  try {
    const glb = withGlbHeader(new Uint8Array(randomBytes(3_000_000)))
    const metadata = JSON.stringify({ scanName: 'Keyed', note: 'x'.repeat(2_000_000) })
    const send = () => rawUpload(server, { 'Content-Type': MULTIPART, 'Idempotency-Key': 'sess-1:keyed' }, [
      filePartHead('file', 'keyed.glb'),
      glb,
      textPart('metadata', metadata) + CLOSE,
    ])
    const first = await send()
    assertEquals(first.status, 200, `${first.text}\n${server.log()}`)
    const again = await send()
    assertEquals([again.status, again.headers['idempotent-replayed'], JSON.parse(again.text)], [200, 'true', JSON.parse(first.text)])
    const updates = await fs.readFile(`${server.scansDir}/../hash-updates.txt`, 'utf8').catch(() => '')
    assertEquals(updates.split('\n').filter(Boolean), [], 'every hash update was a megabyte or less')
  } finally {
    await server.stop()
  }
})
