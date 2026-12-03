/**
 * S-06 of the 2026-12-02 iOS review, on the real server (server_core_harness.ts): a request whose Host header names a
 * host the server does not answer to gets 421 before any route runs, the WebSocket upgrade included, and the log says
 * once how to allow the name. The names it answers are in host_check.test.ts; here, that the server answers the ones it
 * is reached by: the name Vite's proxy sends (localhost:8000, API_TARGET's default), 127.0.0.1:8000, localhost, its
 * Tailscale name, a container's own name, the hosts of ALLOWED_ORIGIN_PREFIX, APP_BASE_URL and FDANYONE_CALLBACK_BASE,
 * and on a Companion Hub the app's own names (APP_LOCAL_DOMAIN, APP_DOMAIN, APP_BASE_HOST) and the names the Hub lists
 * (HUB_GATEWAY_ALLOWED_HOSTS), or on a Hub that lists none, its tailnet names, host.docker.internal and its LAN names.
 *
 * fetch() sends the Host of the URL it is given, so these requests go through node:http, which sends the one asked for.
 *
 *   node --test tests/unit/server/host_check_server.test.ts
 */
import { assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { request } from 'node:http'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'

/** GET `path` on the server with `host` as the Host header: the status and the body. */
function getAs(server: RunningServer, host: string, path = '/health'): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.port, path, headers: { Host: host }, timeout: 10_000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('timeout', () => req.destroy(new Error(`no answer for Host ${host}`)))
    req.on('error', reject)
    req.end()
  })
}

/** A WebSocket upgrade to /events with `host` as the Host header: 101 when the socket opens, else the status sent. */
function upgradeAs(server: RunningServer, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port: server.port,
      path: '/events',
      timeout: 10_000,
      headers: {
        Host: host,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    })
    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode ?? 0)
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('timeout', () => req.destroy(new Error(`no answer to the upgrade for Host ${host}`)))
    req.on('error', reject)
    req.end()
  })
}

const REFUSED_LINE = /Refused a request for "evil\.example:\d+" with 421/g

/** The server's log once it holds `pattern`, or after `ms` without it: its output arrives a little after its answers. */
async function logWith(server: RunningServer, pattern: RegExp, ms = 5000): Promise<string> {
  const deadline = Date.now() + ms
  while (!new RegExp(pattern.source).test(server.log()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return server.log()
}

test('the names a default install is reached by are answered, and any other is refused 421 and logged once', async () => {
  const server = await startServer()
  try {
    const port = server.port
    for (const host of [`127.0.0.1:${port}`, '127.0.0.1:8000', `localhost:${port}`, `[::1]:${port}`, 'scan.test:5173', 'ci-web-xr-scan:8000']) {
      assertEquals((await getAs(server, host)).status, 200, host)
    }
    const refused = await getAs(server, `evil.example:${port}`, '/projects')
    assertEquals(refused.status, 421)
    assertEquals(JSON.parse(refused.text).code, 'misdirected-host')
    assertEquals((await getAs(server, `evil.example:${port}`)).status, 421, 'every route, /health included')
    assertEquals((await getAs(server, 'scan.test.evil.example')).status, 421)
    assertEquals((await getAs(server, 'scan-box.lan:8000')).status, 421, 'a LAN name no setting gives')
    const log = await logWith(server, /does not answer to scan\.test\.evil\.example\./)
    assertEquals(log.match(REFUSED_LINE)?.length, 1, log)
    assertStringIncludes(log, 'set ALLOWED_ORIGIN_PREFIX to that name\'s origin, with the scheme and port its pages are served on')
    assertStringIncludes(log, 'set FDANYONE_CALLBACK_BASE to the origin they are served on')
  } finally {
    await server.stop()
  }
})

test('a WebSocket upgrade for a refused name is refused 421, and one for an answered name opens', async () => {
  const server = await startServer()
  try {
    assertEquals(await upgradeAs(server, 'evil.example'), 421)
    assertEquals(await upgradeAs(server, `127.0.0.1:${server.port}`), 101)
  } finally {
    await server.stop()
  }
})

test('the hosts of ALLOWED_ORIGIN_PREFIX, APP_BASE_URL and FDANYONE_CALLBACK_BASE are answered, on any port', async () => {
  const server = await startServer({
    ALLOWED_ORIGIN_PREFIX: 'https://scan.example.com',
    APP_BASE_URL: 'https://ci-web-xr-scan-a1.hub.example',
    // The address a 4D service is given to fetch clips from, by a LAN name of the box's own.
    FDANYONE_CALLBACK_BASE: 'http://scan-box.lan:8000',
  })
  try {
    for (const host of ['scan.example.com', 'scan.example.com:8443', 'ci-web-xr-scan-a1.hub.example', 'scan-box.lan:8000', 'scan.test']) {
      assertEquals((await getAs(server, host)).status, 200, host)
    }
    assertEquals((await getAs(server, 'hub.example')).status, 421)
    assertMatch(await logWith(server, /does not answer to hub\.example\./), /does not answer to hub\.example\./)
  } finally {
    await server.stop()
  }
})

test('on a Companion Hub that lists no names, the app\'s names and the ones every Hub routes by are answered, and another app\'s is refused', async () => {
  // The env a Hub older than v0.3.17 writes for an app (OWN_HOST_VARIABLES in CI-Hub's compose-preparation.ts), with
  // no HUB_GATEWAY_ALLOWED_HOSTS: Traefik's router for the Cloudflare tunnel matches APP_LOCAL_DOMAIN, so every request
  // it forwards carries that name, here one under the tunnel's public domain.
  const server = await startServer({
    APP_BASE_URL: 'https://scan.example.com',
    APP_BASE_HOST: 'scan.example.com',
    APP_LOCAL_DOMAIN: 'ci-web-xr-scan-bdc.hub-kyle.ci.computer',
    APP_DOMAIN: 'hub-box.example.net',
  })
  try {
    const answered = [
      'ci-web-xr-scan-bdc.hub-kyle.ci.computer', 'ci-web-xr-scan-bdc.hub-kyle.ci.computer:8000', 'hub-box.example.net:8000',
      'scan.example.com',
      // Private VPN (tailscale serve passes on the tailnet browser's Host), the Hub's other containers, and the LAN.
      'hub.tail1234.ts.net:18878', 'host.docker.internal:18878', 'hub.local:18878', 'hub.lan',
    ]
    for (const host of answered) assertEquals((await getAs(server, host)).status, 200, host)
    assertEquals((await getAs(server, 'ci-web-xr-other-a1.hub-kyle.ci.computer:8000')).status, 421, 'another app on the same Hub')
    assertEquals((await getAs(server, 'ts.net.evil.example')).status, 421)
    const log = await logWith(server, /does not answer to ts\.net\.evil\.example\./)
    assertMatch(log, /does not answer to ci-web-xr-other-a1\.hub-kyle\.ci\.computer\./)
    assertStringIncludes(log, 'On a Companion Hub it answers IP addresses, localhost, one-label names')
  } finally {
    await server.stop()
  }
})

test('on a Companion Hub that lists names (HUB_GATEWAY_ALLOWED_HOSTS), its tailnet names and host.docker.internal are answered, and other names refused', async () => {
  // What Hub v0.3.17 writes for Scan on Private VPN with the port on 127.0.0.1 only (CI-Hub gatewayAllowedHosts): the
  // router's `<app>.<store>`, host.docker.internal and every name under .ts.net, and no LAN suffix.
  const server = await startServer({
    APP_DOMAIN: '192.168.1.20:18878',
    HUB_GATEWAY_ALLOWED_HOSTS: 'ci-web-xr-scan.bdc,host.docker.internal,.ts.net',
  })
  try {
    for (const host of ['hub.tail1234.ts.net:18878', 'host.docker.internal:18878', 'ci-web-xr-scan.bdc', '192.168.1.20:18878']) {
      assertEquals((await getAs(server, host)).status, 200, host)
    }
    assertEquals(await upgradeAs(server, 'hub.tail1234.ts.net:18878'), 101, 'the WebSocket upgrade by the tailnet name')
    for (const host of ['hub.local:18878', 'ts.net.evil.example', 'evilts.net', 'evil.example:18878']) {
      assertEquals((await getAs(server, host)).status, 421, host)
    }
    const log = await logWith(server, /does not answer to evil\.example\./)
    assertMatch(log, /does not answer to hub\.local\./)
    assertStringIncludes(log, 'HUB_GATEWAY_ALLOWED_HOSTS, which the Hub writes from v0.3.17')
  } finally {
    await server.stop()
  }
})
