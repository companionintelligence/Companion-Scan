/**
 * POST /upload-scan reads its body as it arrives (server/scan_upload_form.ts) on the running server: the scan file is
 * written to the scans folder's tmp while the body is still coming, so a large body is never parsed whole on the
 * server's one thread, as Response.formData() parsed it. The replies are the ones the route gave before: 413 past the
 * cap, 400 for a body with no file, and 500 for a body it cannot read, which the offline queue sends again (public/sw.js
 * drops a scan after most 4xx). Nothing is left in tmp.
 *
 *   node --test tests/unit/server/scan_upload_stream.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { test } from 'node:test'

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
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/upload-scan', headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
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
    const glb = new Uint8Array(randomBytes(3_000_000))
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
