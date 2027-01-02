/**
 * S-03 of the 2026-12-02 iOS review, on the real server (server_core_harness.ts): with LISTEN_HOST unset the API
 * answers on 127.0.0.1, over plain HTTP only, and refuses this machine's other addresses, its LAN and tailnet ones;
 * LISTEN_HOST=0.0.0.0 answers on them, and with sign-in off says so once at start and serves anyway; with the session
 * guard in it says nothing; and a LISTEN_HOST that is not an address stops the server at boot.
 *
 * Another machine is stood in for by this machine's own non-loopback addresses: a connection to one of them reaches a
 * socket that listens on 0.0.0.0 and not one that listens on 127.0.0.1, as a phone's would. On a machine with none (a
 * sandbox with no network) those checks have nothing to connect to, and the test says so.
 *
 *   node --test tests/unit/server/listen_host_server.test.ts
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import { bootOutcome, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { connect, createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { connect as connectTls } from 'node:tls'
import { test, type TestContext } from 'node:test'

const WARNING = /WARNING: LISTEN_HOST is /g

/** 'open' when a TCP connection to host:port opens, else the error code. */
function tryConnect(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve('timeout')
    }, 5_000)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve('open')
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(error.code ?? error.message)
    })
  })
}

/**
 * This machine's IPv4 addresses other than loopback: the LAN one, the tailnet one, any other. Only those on which a
 * socket bound to 0.0.0.0 answers, tried with one of our own first: a full-tunnel VPN's own address drops every
 * connection this machine makes to it, so it can show neither an answer nor a refusal. Those left out are named.
 */
async function otherAddresses(t: TestContext): Promise<string[]> {
  const all = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address)
  const control = createServer((socket) => socket.destroy())
  await new Promise<void>((resolve) => control.listen(0, '0.0.0.0', resolve))
  const { port } = control.address() as AddressInfo
  try {
    const answers = await Promise.all(all.map((address) => tryConnect(address, port)))
    all.forEach((address, i) => answers[i] === 'open' || t.diagnostic(`${address} answers nobody on this machine (${answers[i]}): left out`))
    return all.filter((_, i) => answers[i] === 'open')
  } finally {
    await new Promise((resolve) => control.close(resolve))
  }
}

/**
 * 'secure' when a TLS handshake with host:port completes, else the error code. The certificate is not checked: the
 * question is only whether the port speaks TLS at all.
 */
function tryTls(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connectTls({ host, port, rejectUnauthorized: false })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve('timeout')
    }, 5_000)
    socket.once('secureConnect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve('secure')
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(error.code ?? error.message)
    })
  })
}

/**
 * The server's output once `pattern` is in it, or after `ms` without it. The warning goes to stderr after the
 * listening line goes to stdout, and the harness resolves on the listening line, so the warning can come a moment later.
 */
async function logAfter(server: RunningServer, pattern: RegExp, ms = 3_000): Promise<string> {
  const until = Date.now() + ms
  while (!new RegExp(pattern.source).test(server.log()) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return server.log()
}

test('LISTEN_HOST unset: 127.0.0.1 answers over plain HTTP only, this machine\'s LAN and tailnet addresses refuse, and nothing warns', async (t) => {
  const server = await startServer()
  try {
    assertMatch(server.log(), new RegExp(`Listening on http://127\\.0\\.0\\.1:${server.port}/ \\(http://localhost:${server.port}/\\)`))
    assertEquals((await server.get('/health')).status, 200)
    // A TLS handshake fails: so an https:// 4D callback base on this port would fail every fetch, whatever LISTEN_HOST
    // says. Its default is the HTTPS page origin instead, and the docs pair this port with http:// (listen_host.test.ts).
    const tls = await tryTls('127.0.0.1', server.port)
    assert(tls !== 'secure', 'the API port completed a TLS handshake')
    t.diagnostic(`a TLS handshake with the API port: ${tls}`)
    const others = await otherAddresses(t)
    if (others.length === 0) t.diagnostic('this machine has no address but loopback that answers: there is nothing to see refused')
    for (const address of others) assertEquals(await tryConnect(address, server.port), 'ECONNREFUSED', address)
    assertEquals((await logAfter(server, WARNING, 500)).match(WARNING), null, server.log())
  } finally {
    await server.stop()
  }
})

test('LISTEN_HOST=0.0.0.0 with sign-in off: the other addresses answer, and the start-up log warns once', async (t) => {
  const server = await startServer({ LISTEN_HOST: '0.0.0.0' })
  try {
    assertMatch(server.log(), new RegExp(`Listening on http://0\\.0\\.0\\.0:${server.port}/`))
    const log = await logAfter(server, WARNING)
    assertEquals(log.match(WARNING)?.length, 1, log)
    assertStringIncludes(log, `[server] WARNING: LISTEN_HOST is 0.0.0.0 and sign-in is off, so anyone who can reach port ${server.port} on any address of this machine`)
    const others = await otherAddresses(t)
    if (others.length === 0) t.diagnostic('this machine has no address but loopback that answers: there is nothing to see answer')
    for (const address of others) {
      const reply = await fetch(`http://${address}:${server.port}/health`, { signal: AbortSignal.timeout(10_000) })
      assertEquals(reply.status, 200, address)
      await reply.body?.cancel()
    }
  } finally {
    await server.stop()
  }
})

test('LISTEN_HOST=0.0.0.0 with the session guard in (sign-in on, or SCAN_REQUIRE_AUTH=1): no warning', async () => {
  for (const guard of [SIGN_IN_ON, { SCAN_REQUIRE_AUTH: '1' }]) {
    const server = await startServer({ ...guard, LISTEN_HOST: '0.0.0.0' })
    try {
      assertEquals((await server.get('/scans')).status, 401, 'the data routes ask who is calling')
      assertEquals((await logAfter(server, WARNING, 500)).match(WARNING), null, server.log())
    } finally {
      await server.stop()
    }
  }
})

test('a LISTEN_HOST that is not an IP address stops the server at boot, with the reason, and it never listens', async () => {
  const { exitCode, output } = await bootOutcome({ LISTEN_HOST: 'scan-box.example.ts.net' })
  assertEquals(exitCode, 1, output)
  assertStringIncludes(output, '[server] LISTEN_HOST="scan-box.example.ts.net" is not an IP address')
  assert(!/Listening on/.test(output), 'it never served a request')
})
