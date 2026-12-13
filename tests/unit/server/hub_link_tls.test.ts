/**
 * `npm run hub -- connect` against a Hub over real TLS, with the certificates in tests/fixtures/tailscale-cert (made for
 * tests, protecting nothing): the real command in a process of its own, a Portal stand-in on this machine, and a Hub
 * stand-in whose certificate is expired, made for another name, or from an authority the command does not trust. Each
 * must be told as a certificate problem, and nothing may reach the Hub: no request, no token from Portal.
 *
 *   node --test tests/unit/server/hub_link_tls.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { runCommand } from '../../../server/subprocess.ts'
import { serveFetch } from './http_server.ts'
import * as fs from 'node:fs/promises'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = (name: string): Promise<string> => fs.readFile(new URL(`tests/fixtures/tailscale-cert/${name}`, REPO_ROOT), 'utf8')

/** The authority that signed the fixtures: the last certificate of a fixture's file, which holds the chain. */
const authorityOf = (chain: string): string => `${chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!.at(-1)!}\n`

async function hubWith(fixtureName: 'valid' | 'expired' | 'wrong-host') {
  const requests: string[] = []
  const handshakeFailures: string[] = []
  const server = https.createServer({ key: await fixture(`${fixtureName}-key.pem`), cert: await fixture(`${fixtureName}-cert.pem`) }, (req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.authorization ? 'with' : 'without'} authorization`)
    res.writeHead(404).end('not here')
  })
  server.on('tlsClientError', (error) => handshakeFailures.push(String((error as NodeJS.ErrnoException).code ?? error)))
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  return {
    url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    handshakeFailures,
    close: () => new Promise<void>((closed) => {
      server.close(() => closed())
      server.closeAllConnections()
    }),
  }
}

/** A Portal on this machine that signs the person in at once and lists one Hub, keeping what it was asked. */
function portalStandIn() {
  const asked: string[] = []
  return {
    asked,
    start: () => serveFetch(async (req) => {
      const { pathname } = new URL(req.url)
      asked.push(`${req.method} ${pathname}`)
      if (pathname === '/api/auth/device/code') {
        return Response.json({ device_code: 'device-code', user_code: 'ABCDWXYZ', verification_uri: 'http://127.0.0.1/device', expires_in: 300, interval: 1 })
      }
      if (pathname === '/api/auth/device/token') return Response.json({ access_token: 'portal-token', token_type: 'Bearer', expires_in: 3600 })
      if (pathname === '/api/users/me/hubs') return Response.json({ hubs: [{ deviceId: 'hub-tls', name: 'TLS Hub', url: null, tailnetName: null }] })
      if (pathname.endsWith('/token')) return Response.json({ access_token: 'hub-token', token_type: 'Bearer', expires_in: 600 })
      return new Response('no', { status: 404 })
    }),
  }
}

const WITHOUT = new Set(['NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_OPTIONS', 'WORLDS_DIR'])

/** `connect --url <the Hub>` as a process of its own. `trust` is the authority the process is told to trust, if any. */
async function connectTo(hubUrl: string, portalUrl: string, trust: string | null) {
  const home = await makeTempDir({ prefix: 'hub-link-tls-' })
  const authority = join(home, 'authority.pem')
  if (trust !== null) await fs.writeFile(authority, trust)
  const env: Record<string, string> = { WORLDS_DIR: join(home, 'worlds'), ...(trust !== null ? { NODE_EXTRA_CA_CERTS: authority } : {}) }
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined && !WITHOUT.has(name)) env[name] ??= value
  const script = fileURLToPath(new URL('server/hub_link.ts', REPO_ROOT))
  const done = await runCommand(process.execPath, {
    args: [script, 'connect', '--portal', portalUrl, '--hub', 'hub-tls', '--url', hubUrl],
    cwd: home,
    clearEnv: true,
    env,
  })
  const out = new TextDecoder().decode(done.stdout) + new TextDecoder().decode(done.stderr)
  const kept = await fs.readdir(join(home, 'worlds')).catch(() => [] as string[])
  return { code: done.code, out, kept }
}

test('an expired certificate, one made for another name and one from an authority not trusted are each told as that, and nothing is sent', async () => {
  const portal = portalStandIn()
  const portalServer = await portal.start()
  const authority = authorityOf(await fixture('valid-cert.pem'))
  try {
    const cases: Array<['valid' | 'expired' | 'wrong-host', string | null, string]> = [
      ['expired', authority, 'it has expired'],
      ['wrong-host', authority, 'it was made for a different name'],
      ['valid', null, 'it was issued by an authority this machine does not trust'],
    ]
    for (const [fixtureName, trust, said] of cases) {
      const hub = await hubWith(fixtureName)
      try {
        const before = portal.asked.length
        const done = await connectTo(hub.url, portalServer.url, trust)
        assertEquals(done.code, 1, `${fixtureName}\n${done.out}`)
        assertStringIncludes(done.out, `The certificate of ${hub.url} was rejected: ${said}. Nothing was sent to it.`)
        assertFalse(done.out.includes('does not answer as'), done.out)
        assertFalse(/unauthorized|insecure|disable|ignore|skip|bypass|override/i.test(done.out), done.out)
        for (const secret of ['portal-token', 'hub-token', 'device-code']) assertFalse(done.out.includes(secret), secret)
        // The handshake failed, so the Hub heard no request at all; Portal was asked for no token for it.
        assertEquals(hub.requests, [], fixtureName)
        assert(hub.handshakeFailures.length > 0, `${fixtureName}: the Hub should have seen a handshake that ended`)
        assertEquals(portal.asked.slice(before).filter((line) => line.endsWith('/token') && line.includes('/hubs/')), [])
        assertEquals(done.kept, [], 'no link is kept')
      } finally {
        await hub.close()
      }
    }
  } finally {
    await portalServer.close()
  }
})

test('a certificate that is accepted is not told as a problem: an address that answers nothing of a Hub is the usual "does not answer"', async () => {
  const portal = portalStandIn()
  const portalServer = await portal.start()
  const hub = await hubWith('valid')
  try {
    const done = await connectTo(hub.url, portalServer.url, authorityOf(await fixture('valid-cert.pem')))
    assertEquals(done.code, 1, done.out)
    assertStringIncludes(done.out, `${hub.url} does not answer as "TLS Hub"`)
    assertFalse(done.out.includes('certificate'), done.out)
    // It was asked who it is, with no Authorization header, and nothing more.
    assertEquals(hub.requests, ['GET /api/auth/portal/desktop-config without authorization'])
  } finally {
    await hub.close()
    await portalServer.close()
  }
})
