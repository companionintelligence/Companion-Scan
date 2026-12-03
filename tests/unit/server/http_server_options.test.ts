/**
 * The options server/main.ts starts its HTTP server with (server/http_server_options.ts, S-08 of the 2026-12-02 iOS
 * review): no time limit on a request, and 60 s for its headers. Node takes `requestTimeout: 0` alone to turn the header
 * timeout off too, which is why both are set. The behaviour is shown on a server of Node's own with the same options
 * scaled down to milliseconds: a request whose headers stop arriving is closed, and an upload whose body takes longer
 * than that is not. And the limit this does not lift: Vite's HTTPS server on :5173 keeps Node's 300 s for HTTP/1.1.
 *
 *   node --test tests/unit/server/http_server_options.test.ts
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import { API_SERVER_OPTIONS, HEADERS_TIMEOUT_MS } from '../../../server/http_server_options.ts'
import { createAdaptorServer } from '@hono/node-server'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { createServer, type Server, type ServerOptions } from 'node:http'
import { createSecureServer } from 'node:http2'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('no limit on a request, and 60 s for its headers', () => {
  assertEquals(API_SERVER_OPTIONS, { requestTimeout: 0, headersTimeout: 60_000 })
  assertEquals(HEADERS_TIMEOUT_MS, 60_000)
  const server = createServer(API_SERVER_OPTIONS)
  assertEquals([server.requestTimeout, server.headersTimeout], [0, HEADERS_TIMEOUT_MS])
  // What `requestTimeout: 0` on its own did, and why headersTimeout is set beside it.
  const alone = createServer({ requestTimeout: 0 })
  assertEquals(alone.headersTimeout, 0)
})

test('server/main.ts starts its server with these options, and @hono/node-server hands them to Node', async () => {
  const main = await fs.readFile(fileURLToPath(new URL('server/main.ts', REPO_ROOT)), 'utf8')
  const serve = /const server = serve\(\{([\s\S]*?)\n\}, \(info\)/.exec(main)?.[1]
  assert(serve, 'server/main.ts no longer calls serve() in the shape this test reads')
  assertMatch(serve, /\n {2}serverOptions: API_SERVER_OPTIONS,/)
  // serve() is createAdaptorServer() and a listen; this makes the same server without listening.
  const adapted = createAdaptorServer({ fetch: () => new Response('ok'), serverOptions: API_SERVER_OPTIONS }) as Server
  assertEquals([adapted.requestTimeout, adapted.headersTimeout], [0, HEADERS_TIMEOUT_MS])
})

/** A server of Node's own with `options`, answering 200 once a request's body has all arrived. */
async function listening(options: ServerOptions): Promise<{ server: Server; port: number }> {
  const server = createServer(options, (req, res) => {
    req.resume()
    req.on('end', () => res.end('ok'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, port: (server.address() as AddressInfo).port }
}

/** Everything the server sends on `socket` until it closes it, or null when it is still open after `ms`. */
function replyWithin(socket: Socket, ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    let text = ''
    const timer = setTimeout(() => resolve(null), ms)
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => (text += chunk))
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(text)
    })
  })
}

const SCALED: ServerOptions = { requestTimeout: 0, headersTimeout: 200, connectionsCheckingInterval: 50 }

test('a request whose headers stop arriving is closed once the header timeout passes', async () => {
  const { server, port } = await listening(SCALED)
  const socket = connect(port, '127.0.0.1')
  try {
    socket.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n')
    const reply = await replyWithin(socket, 3000)
    assert(reply !== null, 'the connection was still open well after the header timeout')
    assertMatch(reply, /^HTTP\/1\.1 408 /)
  } finally {
    socket.destroy()
    server.close()
  }
})

test('a body may take longer than the header timeout once the headers are in', async () => {
  const { server, port } = await listening(SCALED)
  const socket = connect(port, '127.0.0.1')
  try {
    socket.write('POST /ingest-video HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 4\r\nConnection: close\r\n\r\n')
    for (const byte of 'abcd') {
      await new Promise((resolve) => setTimeout(resolve, 150))
      socket.write(byte)
    }
    const reply = await replyWithin(socket, 3000)
    assert(reply !== null, 'no answer')
    assertMatch(reply, /^HTTP\/1\.1 200 /)
  } finally {
    socket.destroy()
    server.close()
  }
})

test('a server like Vite\'s HTTPS one (node:http2 with allowHTTP1) still ends an HTTP/1.1 request after 300 s', () => {
  // Vite 8 makes its HTTPS server this way (resolveHttpServer in vite's dist/node/chunks/node.js), and vite.config.ts
  // does not change the limit, so a phone's upload over HTTP/1.1 through :5173 is still cut off after 5 minutes there.
  // @types/node does not declare these on an http2 server, but Node sets them on one that takes HTTP/1.1 too.
  const vite = createSecureServer({ allowHTTP1: true }) as unknown as { requestTimeout: number; headersTimeout: number }
  assertEquals([vite.requestTimeout, vite.headersTimeout], [300_000, 60_000])
})
