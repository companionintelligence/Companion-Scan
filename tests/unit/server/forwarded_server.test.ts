/**
 * C-02 of the 2026-12-02 iOS review, on the real server (server_core_harness.ts) with sign-in on and LISTEN_HOST=0.0.0.0,
 * reached from another address of this machine: what a phone pointed at the API's own port would be, or a Hub's Traefik.
 *
 *  - With no proxy listed, the X-Forwarded-* headers such a caller sends are its own claims and change nothing: the
 *    device sign-in address and the share links are the address it reached, over plain HTTP, and the approval page names
 *    the caller. The server says at start that APP_BASE_URL is unset and which address to give it.
 *  - The Hub case: with that address in HUB_TRUSTED_PROXY_CIDRS, as a Hub writes Traefik's, the same headers are the
 *    proxy's word: the client's address, HTTPS, and the host it opened, when the server answers to that host.
 *
 * Another machine is stood in for by this machine's own non-loopback IPv4 address, as listen_host_server.test.ts does.
 * On a machine with none (a sandbox with no network) only the start-up lines are checked, and the test says so.
 *
 *   node --test tests/unit/server/forwarded_server.test.ts
 */
import { test } from 'node:test'
import { networkInterfaces } from 'node:os'
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import { companionSession, defaultWorldTokens, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'

const WARNING = /WARNING: sign-in is on, APP_BASE_URL is unset and LISTEN_HOST is 0\.0\.0\.0\./

/** This machine's first IPv4 address other than loopback, or null. */
function otherAddress(): string | null {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)?.address ?? null
}

/** The server's output once `pattern` is in it, or after `ms` without it: the warnings go to stderr after the listening line. */
async function logAfter(server: RunningServer, pattern: RegExp, ms = 3_000): Promise<string> {
  const until = Date.now() + ms
  while (!pattern.test(server.log()) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
  return server.log()
}

/** A request to the API's own port at `address`, so the server sees that address as the peer. */
async function from(address: string, port: number, method: string, path: string, headers: Record<string, string>, body?: string) {
  const res = await fetch(`http://${address}:${port}${path}`, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  return { status: res.status, headers: res.headers, text: await res.text() }
}

const codeRequest = JSON.stringify({ client_id: 'companion-unity-scan', device_name: 'Quest 3' })

test('reached from another machine with no proxy listed: its X-Forwarded-* headers are its own claims, and the start-up log names APP_BASE_URL', async (t) => {
  const server = await startServer({ ...SIGN_IN_ON, LISTEN_HOST: '0.0.0.0' })
  try {
    const log = await logAfter(server, WARNING)
    assertEquals(log.match(new RegExp(WARNING.source, 'g'))?.length, 1, log)
    assertStringIncludes(log, 'Set APP_BASE_URL to the HTTPS address people open: https://scan.test:5173 under npm start')
    const address = otherAddress()
    if (address === null) {
      t.diagnostic('this machine has no address but loopback: no caller from another address to try')
      return
    }
    const forged = { 'X-Forwarded-For': '198.51.100.9', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'scan.test:5173' }
    const own = `http://${address}:${server.port}`

    const code = await from(address, server.port, 'POST', '/authenticate/device/code', { 'Content-Type': 'application/json', ...forged }, codeRequest)
    assertEquals(code.status, 200, code.text)
    const grant = JSON.parse(code.text) as { verification_uri: string; user_code: string }
    assertEquals(grant.verification_uri, `${own}/authenticate/device`, 'the address it reached, not the one it named')

    const page = await from(address, server.port, 'GET', `/authenticate/device?user_code=${grant.user_code}`, {
      Cookie: `cs_session=${encodeURIComponent(await companionSession())}`, ...forged,
    })
    assertEquals(page.status, 200, page.text.slice(0, 300))
    assertStringIncludes(page.text, `<dt>Asked from</dt><dd>${address}<br>`, 'the caller, not 198.51.100.9')

    const start = await from(address, server.port, 'GET', '/authenticate/oidc', forged)
    assertEquals(start.status, 302)
    assertEquals(new URL(start.headers.get('location') ?? '').searchParams.get('redirect_uri'), `${own}/authenticate/oidc/callback`)
    for (const line of start.headers.getSetCookie()) assert(!line.includes('Secure'), `not Secure on a plain-HTTP connection: ${line}`)

    const tokens = await defaultWorldTokens(server)
    const share = await from(address, server.port, 'GET', `/worlds/default/share?token=${encodeURIComponent(tokens['editor'] ?? '')}`, forged)
    assertEquals(share.status, 200, share.text)
    for (const link of Object.values((JSON.parse(share.text) as { links: Record<string, string> }).links)) {
      assert(link.startsWith(`${own}/`), `a share link on the address it reached: ${link}`)
    }
  } finally {
    await server.stop()
  }
})

test('the Hub case: from a proxy in HUB_TRUSTED_PROXY_CIDRS the client\'s address, HTTPS and an answered host are believed', async (t) => {
  const address = otherAddress()
  // With no other address there is no peer to list; the start-up line is still checked, with a range no peer here has.
  const listed = address === null ? '172.18.0.5/32' : `${address}/32`
  const server = await startServer({
    ...SIGN_IN_ON,
    LISTEN_HOST: '0.0.0.0',
    HUB_TRUSTED_PROXY_CIDRS: `${listed},traefik`,
    // The Hub's own name for the app, which its Traefik router matches and sends as the forwarded host.
    APP_LOCAL_DOMAIN: 'ci-web-xr-scan-a1.ci.lan',
  })
  try {
    const log = await logAfter(server, /Forwarded headers are believed/)
    assertStringIncludes(log, `[server] Forwarded headers are believed from this machine and from HUB_TRUSTED_PROXY_CIDRS: ${listed}`)
    assertStringIncludes(log, 'HUB_TRUSTED_PROXY_CIDRS has entries that are not an IP address or a range, left out: "traefik"')
    if (address === null) {
      t.diagnostic('this machine has no address but loopback: no proxy from another address to try')
      return
    }
    // What Traefik sends for a browser on the LAN that opened https://ci-web-xr-scan-a1.ci.lan.
    const traefik = { 'X-Forwarded-For': '192.168.77.20', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'ci-web-xr-scan-a1.ci.lan' }
    const code = await from(address, server.port, 'POST', '/authenticate/device/code', { 'Content-Type': 'application/json', ...traefik }, codeRequest)
    assertEquals(code.status, 200, code.text)
    const grant = JSON.parse(code.text) as { verification_uri: string; user_code: string }
    assertEquals(grant.verification_uri, 'https://ci-web-xr-scan-a1.ci.lan/authenticate/device')

    const page = await from(address, server.port, 'GET', `/authenticate/device?user_code=${grant.user_code}`, {
      Cookie: `cs_session=${encodeURIComponent(await companionSession())}`, ...traefik,
    })
    assertStringIncludes(page.text, '<dt>Asked from</dt><dd>192.168.77.20<br>', 'the browser behind the proxy')

    const start = await from(address, server.port, 'GET', '/authenticate/oidc', traefik)
    assertEquals(new URL(start.headers.get('location') ?? '').searchParams.get('redirect_uri'), 'https://ci-web-xr-scan-a1.ci.lan/authenticate/oidc/callback')
    for (const line of start.headers.getSetCookie().filter((cookie) => !cookie.includes('Max-Age=0'))) assertMatch(line, /; Secure$/, line)

    // A host the server does not answer to is the proxy's mistake, or a visitor's: set aside, and logged once.
    const stray = await from(address, server.port, 'POST', '/authenticate/device/code', {
      'Content-Type': 'application/json', ...traefik, 'X-Forwarded-Host': 'other-app.example.com',
    }, codeRequest)
    assertEquals((JSON.parse(stray.text) as { verification_uri: string }).verification_uri, `http://${address}:${server.port}/authenticate/device`)
    assertStringIncludes(await logAfter(server, /Set aside X-Forwarded-Host/), `Set aside X-Forwarded-Host "other-app.example.com" from the proxy at ${address}`)
  } finally {
    await server.stop()
  }
})

test('sign-in on with the API on 127.0.0.1, or with APP_BASE_URL set: no warning about APP_BASE_URL', async () => {
  for (const env of [{ ...SIGN_IN_ON }, { ...SIGN_IN_ON, LISTEN_HOST: '0.0.0.0', APP_BASE_URL: 'https://scan.test:5173' }]) {
    const server = await startServer(env)
    try {
      assertEquals((await logAfter(server, /APP_BASE_URL is unset/, 500)).match(/APP_BASE_URL is unset/), null, server.log())
    } finally {
      await server.stop()
    }
  }
})
