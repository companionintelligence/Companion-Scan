/**
 * The HTTPS port on the real server (server_core_harness.ts): with HTTPS_PORT set the server answers over TLS with a
 * certificate it made, a page it served there may open its WebSockets, and another site's page may not.
 *
 *   node --test tests/unit/server/https_server.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, X509Certificate } from 'node:crypto'
import * as fs from 'node:fs/promises'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import type { TLSSocket } from 'node:tls'
import { bootOutcome, type RunningServer, startServer } from './server_core_harness.ts'

/** The HTTPS port from the start log, once the listener is up. */
async function httpsPort(server: RunningServer): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const match = /HTTPS for phones: https:\/\/127\.0\.0\.1:(\d+)\//.exec(server.log())
    if (match) return Number(match[1])
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`no HTTPS listener:\n${server.log()}`)
}

const agent = new https.Agent({ rejectUnauthorized: false })

function get(port: number, url: string): Promise<{ status: number; certificate: string }> {
  return new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, path: url, agent }, (res) => {
      const certificate = (res.socket as TLSSocket).getPeerX509Certificate()?.toString() ?? ''
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode ?? 0, certificate }))
    }).on('error', reject)
  })
}

/** The status of a WebSocket upgrade of `url` from a page at `origin`: 101 when taken. */
function upgrade(port: number, url: string, origin: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port,
      path: url,
      agent: new https.Agent({ rejectUnauthorized: false }),
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        Origin: origin,
      },
    })
    request.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode ?? 101)
    })
    request.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    request.on('error', reject)
    request.end()
  })
}

test('HTTPS_PORT: the server answers over TLS, with a certificate it made and keeps, and its own page may open sockets', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'https-server-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const server = await startServer({ HTTPS_PORT: '0', TLS_DIR: dir })
  t.after(() => server.stop())
  const port = await httpsPort(server)

  const health = await get(port, '/health')
  assert.equal(health.status, 200)
  const served = new X509Certificate(health.certificate)
  assert.equal(served.checkIP('127.0.0.1'), '127.0.0.1')
  assert.equal(served.fingerprint256, new X509Certificate(await fs.readFile(path.join(dir, 'cert.pem'), 'utf8')).fingerprint256)

  assert.equal(await upgrade(port, '/events', `https://127.0.0.1:${port}`), 101)
  assert.equal(await upgrade(port, '/events', 'https://evil.example'), 403)
  assert.equal((await server.get('/health')).status, 200, 'the plain port still answers')
})

test('a bad HTTPS setting stops the server at start, with the reason', async () => {
  const outcome = await bootOutcome({ HTTPS_PORT: 'eighty' })
  assert.equal(outcome.exitCode, 1)
  assert.match(outcome.output, /HTTPS_PORT="eighty" is not a port/)
})
