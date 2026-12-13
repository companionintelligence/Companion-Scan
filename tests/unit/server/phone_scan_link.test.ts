/**
 * "Scan with a phone" (src/viewer/device-link.ts `phoneScan`) against what a real server gives and answers: the link built
 * from the server's own share links holds none of their keys where a sign-in does the job; where the server has no
 * sign-in and asks for a key, it is the scanner link the server gave with the Place named; and the Place a phone opened
 * survives the sign-in it is sent to, through the server's own return-address rules.
 *
 *   node --test tests/unit/server/phone_scan_link.test.ts
 */
import { Hono } from 'hono'
import { test } from 'node:test'
import { assert, assertEquals, assertMatch } from './assert.ts'
import { fetchDeviceAccess, phoneScan, type DeviceAccess } from '../../../src/viewer/device-link.ts'
import { signInHref } from '../../../src/shared/sign-in-link.ts'
import { registerPortalAuth, safeRelativePath, type PortalAuthConfig } from '../../../server/portal_auth.ts'
import { companionSession, SIGN_IN_ON, startServer, writeWorldLike, type RunningServer } from './server_core_harness.ts'

const PLACE = 'proj-1700000000000'
const SLUG = `project-${PLACE}`
const ON_SCREEN = `world=${SLUG}&project=${PLACE}`
const access = (signIn: DeviceAccess['signIn'], signedIn: boolean, keyless: DeviceAccess['keyless']): DeviceAccess => ({ signIn, signedIn, keyless })

/** fetch against the spawned server, with a session cookie when the page has one and never a world token. */
function onServer(server: RunningServer, cookie?: string): typeof fetch {
  return ((path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: cookie ? { Cookie: cookie } : {} })) as typeof fetch
}

/** The Place's share links as the server gives them to a page opened with `opts`, and the keys of every link of the Place. */
async function shareLinks(server: RunningServer, opts: { token?: string; cookie?: string }): Promise<{ links: Record<string, string>; keys: string[] }> {
  const tokens = await writeWorldLike(server, SLUG)
  const reply = await server.get(`/worlds/${SLUG}/share`, { token: opts.token === 'editor' ? tokens['editor'] : undefined, cookie: opts.cookie })
  assertEquals(reply.status, 200, reply.text)
  return { links: reply.json<{ links: Record<string, string> }>().links, keys: Object.values(tokens) }
}

function holdsNoKey(url: string, keys: string[]): void {
  assert(!/token/i.test(url), url)
  for (const key of keys) assert(!url.includes(key), `${url} holds a key`)
}

test('the real server, no sign-in: a link built from its share links holds none of their keys', async () => {
  const server = await startServer()
  try {
    const { links, keys } = await shareLinks(server, {})
    assertMatch(links['scanner'] ?? '', /token=scanner-/, 'the server does give the scanner link with its key')
    const scan = phoneScan(links, ON_SCREEN, 'http://unused.example', await fetchDeviceAccess(SLUG, onServer(server)))
    assertEquals(scan.holdsKey, false)
    assertEquals(scan.url, `${new URL(links['scanner']!).origin}/scanner.html?world=${SLUG}&project=${PLACE}`)
    holdsNoKey(scan.url, keys)
  } finally {
    await server.stop()
  }
})

test('the real server, sign-in on: signed in or on a share link alone, the link holds no key and the page is told what the phone needs', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    // A signed-in page: its session is a role in the Place.
    const mine = await shareLinks(server, { cookie })
    const signedIn = phoneScan(mine.links, ON_SCREEN, 'http://unused.example', await fetchDeviceAccess(SLUG, onServer(server, cookie)))
    assertEquals(signedIn.holdsKey, false)
    assertEquals(signedIn.tone, 'info')
    holdsNoKey(signedIn.url, mine.keys)
    // A page opened on the Place's edit link, with no session: the link's key is not copied, and the note says to sign in.
    const shared = await shareLinks(server, { token: 'editor' })
    assertMatch(shared.links['editor'] ?? '', /token=editor-/)
    const onShare = phoneScan(shared.links, ON_SCREEN, 'http://unused.example', await fetchDeviceAccess(SLUG, onServer(server)))
    assertEquals(onShare.holdsKey, false)
    assertEquals(onShare.tone, 'check')
    assertMatch(onShare.text, /has to sign in with a Companion Account/)
    holdsNoKey(onShare.url, shared.keys)
    assertEquals(onShare.url, signedIn.url, 'the same link either way')
  } finally {
    await server.stop()
  }
})

test('the real server, no sign-in but a key asked for: the link is the scanner link the server gave, with the Place named', async () => {
  for (const env of [{ WORLD_STRICT_AUTH: '1' }, { SCAN_REQUIRE_AUTH: '1' }] as Array<Record<string, string>>) {
    const server = await startServer(env)
    try {
      const { links } = await shareLinks(server, { token: 'editor' })
      const asked = await fetchDeviceAccess(SLUG, onServer(server))
      assertEquals(asked.signIn, 'off', JSON.stringify(env))
      assert(asked.keyless !== 'change', JSON.stringify(env))
      const scan = phoneScan(links, ON_SCREEN, 'http://unused.example', asked)
      assertEquals(scan.holdsKey, true)
      const url = new URL(scan.url)
      const given = new URL(links['scanner']!)
      assertEquals(url.searchParams.get('token'), given.searchParams.get('token'), JSON.stringify(env))
      assertEquals(url.searchParams.get('world'), given.searchParams.get('world'))
      assertEquals(url.searchParams.get('project'), PLACE)
      assertEquals(url.origin + url.pathname, given.origin + given.pathname)
    } finally {
      await server.stop()
    }
  }
})

/** CI-Portal as far as a sign-in reads it, in process: its metadata, the token trade and the profile. */
function portalFetch(issuer: string, email: string): typeof fetch {
  return ((input: string | URL | Request) => {
    const url = String(input)
    if (url === `${issuer}/api/auth/.well-known/openid-configuration`) {
      return Promise.resolve(Response.json({
        issuer,
        authorization_endpoint: `${issuer}/api/auth/oauth2/authorize`,
        token_endpoint: `${issuer}/api/auth/oauth2/token`,
        userinfo_endpoint: `${issuer}/api/auth/oauth2/userinfo`,
        jwks_uri: `${issuer}/api/auth/jwks`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      }))
    }
    if (url === `${issuer}/api/auth/oauth2/token`) return Promise.resolve(Response.json({ access_token: 'stub-access', token_type: 'Bearer' }))
    if (url === `${issuer}/api/auth/oauth2/userinfo`) return Promise.resolve(Response.json({ sub: 'portal-user-1', email, email_verified: true, name: 'Test User' }))
    return Promise.resolve(new Response('not found', { status: 404 }))
  }) as unknown as typeof fetch
}

/** The cookies a response sets, as the `name=value` pairs a browser sends back. */
function cookieHeader(res: Response, names: string[]): string {
  return res.headers.getSetCookie().map((line) => line.split(';')[0]!).filter((pair) => names.includes(pair.split('=')[0]!)).join('; ')
}

test('a phone that opened a Place and signs in is returned to the scanner for that Place, by the server\'s own return rules', async () => {
  const issuer = 'https://portal.example'
  const cfg: PortalAuthConfig = {
    enabled: true,
    issuerUrl: issuer,
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: 'https://scan.example',
    allowedEmails: ['owner@example.com'],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: 'integration-secret',
    sessionTtlSec: 3600,
  }
  const app = new Hono()
  registerPortalAuth(app, cfg, { ownerDestination: () => Promise.resolve('/editor?world=default&token=owner-tok'), fetch: portalFetch(issuer, 'owner@example.com') })

  // The page's own address holds a key and other parameters: only the Place's names are sent along.
  const href = signInHref(`?world=${SLUG}&project=${PLACE}&token=scanner-key&mock=1`)
  assertEquals(safeRelativePath(new URL(href, 'https://scan.example').searchParams.get('redirect')), `/?world=${SLUG}&project=${PLACE}`, 'a return address the server takes as it is')
  const init = await app.request(`https://scan.example${href}`)
  assertEquals(init.status, 302)
  const state = new URL(init.headers.get('location')!).searchParams.get('state')!
  const callback = await app.request(`https://scan.example/authenticate/oidc/callback?code=authcode1&state=${state}`, {
    headers: { cookie: cookieHeader(init, ['oidc_state', 'oidc_pkce', 'oidc_redirect']) },
  })
  assertEquals(callback.status, 302, await callback.text())
  assertEquals(callback.headers.get('location'), `/?world=${SLUG}&project=${PLACE}`, 'back to the scanner, on the Place')
  assert(callback.headers.getSetCookie().some((line) => line.startsWith('cs_session=')), 'signed in')

  // With no Place on the page the return is the scanner root, as it was.
  const plain = await app.request(`https://scan.example${signInHref('?mock=1')}`)
  const plainBack = await app.request(`https://scan.example/authenticate/oidc/callback?code=authcode2&state=${new URL(plain.headers.get('location')!).searchParams.get('state')!}`, {
    headers: { cookie: cookieHeader(plain, ['oidc_state', 'oidc_pkce', 'oidc_redirect']) },
  })
  assertEquals(plainBack.headers.get('location'), '/')

  // What the page's address names that is not a well-formed name never reaches the return address, so there is nothing for the
  // server's rules to refuse.
  for (const search of ['?project=//evil.example', '?world=https://evil.example', '?project=../../x']) {
    assertEquals(signInHref(search), signInHref(''), search)
  }
})
