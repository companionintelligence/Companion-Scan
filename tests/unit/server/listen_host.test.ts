/**
 * S-03 of the 2026-12-02 iOS review: the API listens on 127.0.0.1 unless LISTEN_HOST says otherwise
 * (server/listen_host.ts). Here, what a LISTEN_HOST value comes to, the line the server prints once it listens, the
 * warning for an API other machines can reach with sign-in off, and the files outside server/ that must agree with the
 * default: Vite's API_TARGET, the Docker image, device:preflight's advice and the two example env files. Then what the
 * docs say the default does not do, read from the code that decides it: Vite still serves the scan and Place routes on
 * every interface, so sign-in is what protects the scans; the 4D callback's default base is the HTTPS page origin,
 * which needs no LISTEN_HOST, so the docs pair LISTEN_HOST with an http base only; and Vite forwards sign-in with the
 * page's host (C-02), so both env example files say unset is right behind Vite, and give the HTTPS page origin as the
 * value for when it is not. listen_host_server.test.ts starts the real server with these settings,
 * ingest_stream_server.test.ts sees the clip URL the default gives the subsystem, and sign_in_vite_server.test.ts signs
 * in through Vite.
 *
 *   node --test tests/unit/server/listen_host.test.ts
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import {
  DEFAULT_LISTEN_HOST,
  isLoopbackAddress,
  LISTEN_HOST_ENV,
  listeningLine,
  openListenWarning,
  resolveListenHost,
} from '../../../server/listen_host.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/** How the test harnesses read the port when PORT=0 (server_core_harness.ts startServer, and the others). */
const HARNESS_PORT = /Listening on https?:\/\/[^:\s/]+:(\d+)/

const read = (rel: string) => fs.readFile(fileURLToPath(new URL(rel, REPO_ROOT)), 'utf8')

// ── What a value comes to ───────────────────────────────────────────────────

test('unset, blank and localhost all listen on 127.0.0.1, this machine only', () => {
  assertEquals(LISTEN_HOST_ENV, 'LISTEN_HOST')
  assertEquals(DEFAULT_LISTEN_HOST, '127.0.0.1')
  for (const raw of [undefined, null, '', '   ', 'localhost', 'LOCALHOST', ' localhost ']) {
    assertEquals(resolveListenHost(raw), { host: '127.0.0.1', problem: null }, JSON.stringify(raw))
  }
})

test('an IPv4 address is used as it is, 0.0.0.0 and a tailnet address included', () => {
  for (const raw of ['0.0.0.0', '127.0.0.1', '100.101.102.103', '192.168.1.20', ' 10.0.0.5 ']) {
    assertEquals(resolveListenHost(raw), { host: raw.trim(), problem: null }, raw)
  }
})

test('an IPv6 address may come in brackets, and is kept in its shortest spelling', () => {
  assertEquals(resolveListenHost('::'), { host: '::', problem: null })
  assertEquals(resolveListenHost('[::1]'), { host: '::1', problem: null })
  assertEquals(resolveListenHost('0:0:0:0:0:0:0:1'), { host: '::1', problem: null })
  assertEquals(resolveListenHost('fd7a:115c:a1e0:0:0:0:0:1'), { host: 'fd7a:115c:a1e0::1', problem: null })
})

test('a host name, a port, a URL or a short form is a problem that names the setting and the value', () => {
  const refused = ['scan-box.example.ts.net', '0.0.0.0:8000', '*', '127.1', '300.1.1.1', 'http://0.0.0.0', '[::1', 'any']
  for (const raw of refused) {
    const setting = resolveListenHost(raw)
    assertEquals(setting.host, null, raw)
    assert(setting.problem !== null, raw)
    assertStringIncludes(setting.problem, `LISTEN_HOST=${JSON.stringify(raw)} is not an IP address`)
    // And says what would work.
    assertStringIncludes(setting.problem, 'Leave it unset for 127.0.0.1')
    assertStringIncludes(setting.problem, 'set 0.0.0.0 for every interface')
  }
})

test('loopback is 127.0.0.0/8, ::1 and an IPv4-mapped 127 address, and nothing else', () => {
  for (const host of ['127.0.0.1', '127.0.0.2', '127.255.255.254', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']) {
    assert(isLoopbackAddress(host), host)
  }
  for (const host of ['0.0.0.0', '::', '100.101.102.103', '192.168.1.20', '::ffff:192.168.1.20', 'fe80::1', 'localhost', '']) {
    assert(!isLoopbackAddress(host), host)
  }
})

// ── What the server prints ──────────────────────────────────────────────────

test('the listening line keeps the shape the harnesses read the port from', () => {
  assertEquals(listeningLine('127.0.0.1', 8000), 'Listening on http://127.0.0.1:8000/ (http://localhost:8000/)')
  assertEquals(listeningLine('0.0.0.0', 51234), 'Listening on http://0.0.0.0:51234/ (http://localhost:51234/)')
  // localhost does not reach a server that listens on one other address.
  assertEquals(listeningLine('100.101.102.103', 8000), 'Listening on http://100.101.102.103:8000/')
  assertEquals(listeningLine('::1', 8000), 'Listening on http://[::1]:8000/ (http://localhost:8000/)')
  for (const host of ['127.0.0.1', '0.0.0.0', '100.101.102.103']) {
    assertEquals(HARNESS_PORT.exec(listeningLine(host, 43210))?.[1], '43210', host)
  }
})

test('the warning: off the loopback address with no session guard, and only then', () => {
  assertEquals(openListenWarning('127.0.0.1', 8000, false), null)
  assertEquals(openListenWarning('::1', 8000, false), null)
  // Sign-in on, or SCAN_REQUIRE_AUTH=1: every data route asks who is calling.
  assertEquals(openListenWarning('0.0.0.0', 8000, true), null)
  assertEquals(openListenWarning('100.101.102.103', 8000, true), null)

  const everywhere = openListenWarning('0.0.0.0', 8123, false)
  assert(everywhere !== null)
  assertMatch(everywhere, /^WARNING: LISTEN_HOST is 0\.0\.0\.0 and sign-in is off/)
  assertStringIncludes(everywhere, 'anyone who can reach port 8123 on any address of this machine')
  assertStringIncludes(everywhere, 'read, change and delete every scan and Place')
  assertStringIncludes(everywhere, 'Turn sign-in on (PORTAL_OIDC_ENABLED with OIDC_ISSUER_URL).')
  // Leaving LISTEN_HOST unset is not offered as keeping the scans safe: the sentence that names it says the HTTPS page
  // port forwards their routes anyway. Publishing a container's port on 127.0.0.1 is: it is the container's only way in.
  const unset = everywhere.split(/(?<=\.)\s+(?=[A-Z])/).filter((sentence) => sentence.includes('LISTEN_HOST unset'))
  assertEquals(unset.length, 1, everywhere)
  assertStringIncludes(unset[0] ?? '', 'closes this port only: the HTTPS page port forwards the scan and Place routes to anyone who reaches it')
  assertStringIncludes(everywhere, 'In a container, publishing the port on 127.0.0.1 or a private network only')
  assertStringIncludes(everywhere, 'The server starts anyway (docs/operations/DEPLOY.md).')
  assertStringIncludes(openListenWarning('::', 8000, false) ?? '', 'on any address of this machine')
  assertStringIncludes(openListenWarning('100.101.102.103', 8000, false) ?? '', 'port 8000 at 100.101.102.103 ')
  assertStringIncludes(openListenWarning('fd7a:115c:a1e0::1', 8000, false) ?? '', 'port 8000 at [fd7a:115c:a1e0::1] ')
})

test("the page port's warning: the same rule and the same words, for Vite, which forwards the routes whatever LISTEN_HOST is", () => {
  // Vite gives it (vite.config.ts openPageWarning), with the address it listens on and the API's answer on sign-in.
  assertEquals(openListenWarning('127.0.0.1', 5173, false, 'page'), null)
  assertEquals(openListenWarning('::1', 5173, false, 'page'), null)
  assertEquals(openListenWarning('::', 5173, true, 'page'), null)
  for (const host of ['0.0.0.0', '::']) {
    const page = openListenWarning(host, 5173, false, 'page')
    assert(page !== null, host)
    assertMatch(page, /^WARNING: Vite listens on every interface and sign-in is off/)
    // The API's own sentence on who can reach the port and what they can do, with its fix.
    const api = openListenWarning(host, 5173, false) ?? ''
    for (const shared of ['anyone who can reach port 5173 on any address of this machine can read, change and delete every scan and Place', 'Turn sign-in on (PORTAL_OIDC_ENABLED with OIDC_ISSUER_URL).']) {
      assertStringIncludes(api, shared)
      assertStringIncludes(page, shared)
    }
    assertStringIncludes(page, 'it forwards the scan and Place routes to the API whatever LISTEN_HOST is')
    // The page port speaks HTTPS. The API's advice about LISTEN_HOST and containers is not its own.
    for (const notHere of ['plain HTTP', 'leaving LISTEN_HOST unset', 'docker run']) assert(!page.includes(notHere), `${notHere}: ${page}`)
  }
  assertStringIncludes(openListenWarning('100.101.102.103', 5173, false, 'page') ?? '', 'Vite listens on 100.101.102.103 and')
})

// ── The files that must agree with the default ──────────────────────────────

test("Vite's API_TARGET default reaches the address the server listens on by default, by the name localhost", async () => {
  const config = await read('vite.config.ts')
  const fallback = /const API_TARGET = process\.env\.API_TARGET \?\? '([^']+)'/.exec(config)?.[1]
  assert(fallback, 'vite.config.ts no longer gives API_TARGET a default in the shape this test reads')
  // The name comes to the default address, as a LISTEN_HOST value does: Node tries each address localhost resolves to,
  // and the server listens on 127.0.0.1.
  assertEquals(resolveListenHost(new URL(fallback).hostname).host, DEFAULT_LISTEN_HOST)
  assertEquals(new URL(fallback).port, '8000')
  // The proxy sends the target's host as the Host header. With APP_BASE_URL unset the API builds its sign-in addresses
  // from the page's host, which Vite forwards, and from that Host header when it cannot use the forwarded one
  // (server/forwarded.ts): under 127.0.0.1, a sign-in started at https://localhost:5173 would then come back to
  // 127.0.0.1, where the browser does not send localhost's cookies.
  assertEquals(new URL(fallback).hostname, 'localhost', 'the API sees Host: localhost, the host a browser on this machine signs in from')
})

test('the Docker image sets LISTEN_HOST=0.0.0.0, so the published port reaches the server', async () => {
  const dockerfile = await read('Dockerfile')
  // The last stage is the server's image; the one before it builds the web bundle.
  const stages = dockerfile.split(/^FROM\b.*$/m)
  const serverStage = stages[stages.length - 1] ?? ''
  const value = /^ENV\s+LISTEN_HOST=(\S+)\s*$/m.exec(serverStage)?.[1]
  assertEquals(value, '0.0.0.0', 'the server stage of the Dockerfile must set ENV LISTEN_HOST=0.0.0.0')
  assertEquals(resolveListenHost(value), { host: '0.0.0.0', problem: null })
})

test("device:preflight's advice to check the API directly says that box needs LISTEN_HOST", async () => {
  const source = await read('scripts/device-preflight.mjs')
  const at = source.indexOf('To check that API directly')
  assert(at > 0, 'scripts/device-preflight.mjs no longer has the advice this test reads')
  assertMatch(source.slice(at, at + 400), /set API_URL[\s\S]*LISTEN_HOST[\s\S]*127\.0\.0\.1 by default/)
})

test('.env.example and deploy/cscan.env.example show the default, as a value the server takes', async () => {
  for (const file of ['.env.example', 'deploy/cscan.env.example']) {
    const shown = /^#LISTEN_HOST=(.*)$/m.exec(await read(file))?.[1]
    assertEquals(shown, DEFAULT_LISTEN_HOST, `${file} must show #LISTEN_HOST=${DEFAULT_LISTEN_HOST}`)
    assertEquals(resolveListenHost(shown).host, DEFAULT_LISTEN_HOST)
  }
})

// ── What the default does not do, and the docs that say so ──────────────────

/** The comment right above the `#NAME=` line of an env example file, and that line, as one line of prose. */
function envComment(text: string, name: string): string {
  const lines = text.split('\n')
  const at = lines.findIndex((line) => line.startsWith(`#${name}=`))
  assert(at > 0, `no #${name}= line`)
  let start = at
  while (start > 0 && (lines[start - 1] ?? '').startsWith('# ')) start--
  return lines.slice(start, at + 1).map((line) => line.replace(/^#\s?/, '')).join(' ').replace(/\s+/g, ' ')
}

/** The Markdown paragraph that opens with `opening`, as one line. */
function paragraph(text: string, opening: string): string {
  const at = text.indexOf(opening)
  assert(at >= 0, `no paragraph opens with ${opening}`)
  const end = text.indexOf('\n\n', at)
  return text.slice(at, end === -1 ? undefined : end).replace(/\s+/g, ' ')
}

/** The table row for `name` in a Markdown file. */
async function tableRow(file: string, name: string): Promise<string> {
  const row = (await read(file)).split('\n').find((line) => line.startsWith(`| \`${name}\` |`))
  assert(row, `${file} has no row for ${name}`)
  return row
}

const sentences = (text: string) => text.split(/(?<=\.)\s+(?=[A-Z])/)

test('Vite still serves the scan and Place routes on every interface, so the docs say the default closes port 8000 only, and that sign-in protects the scans', async () => {
  // npm start runs `vite --host`, and the systemd unit cscan-web `npm run preview`, which is `vite preview --host`.
  const scripts = (JSON.parse(await read('package.json')) as { scripts: Record<string, string> }).scripts
  assertMatch(scripts['dev'] ?? '', /\bvite --host$/)
  assertMatch(scripts['preview'] ?? '', /\bvite preview --host$/)
  const config = await read('vite.config.ts')
  // Only the dedicated non-Studio simulator may narrow the normal Vite
  // default. The public preview and phone development warnings still apply.
  assertMatch(config, /const desktopPreview = process\.env\.SCAN_XR_DESKTOP === '1'/)
  assertMatch(config, /server: \{\s*host: desktopPreview \? 'localhost' : '0\.0\.0\.0',/)
  const simulator = await read('scripts/serve-8thwall.mjs')
  assertMatch(simulator, /const host = port === 0 \? '127\.0\.0\.1' : 'localhost'/)
  assertMatch(simulator, /server: \{ host, port:/)
  assertMatch(simulator, /LISTEN_HOST: '127\.0\.0\.1'/)
  const routes = /const PROXIED_ROUTES = \[([\s\S]*?)\]/.exec(config)?.[1]
  assert(routes, 'vite.config.ts no longer lists PROXIED_ROUTES in the shape this test reads')
  for (const route of ['/scans', '/projects', '/worlds', '/sessions', '/jobs']) {
    assertMatch(routes, new RegExp(`^\\s*'${route}',`, 'm'), `Vite forwards ${route}`)
  }

  // If a change narrows Vite's bind or its routes, these texts are the ones to revisit.
  const deploy = paragraph(await read('docs/operations/DEPLOY.md'), '**Sign-in is what protects the scans.**')
  assertStringIncludes(deploy, 'The loopback default closes port 8000 and nothing else.')
  assertStringIncludes(deploy, 'DELETE /scans?confirm=delete-all')
  assertStringIncludes(deploy, '`PORTAL_OIDC_ENABLED` with `OIDC_ISSUER_URL`')
  const readme = await tableRow('README.md', 'LISTEN_HOST')
  assertStringIncludes(readme, 'The default closes port 8000 only')
  assertStringIncludes(readme, 'Sign-in is what protects them.')
  for (const file of ['.env.example', 'deploy/cscan.env.example']) {
    const comment = envComment(await read(file), 'LISTEN_HOST')
    assertMatch(comment, /anyone who reaches :5173 can still read and delete every scan/, file)
    assertMatch(comment, /Sign-in is what protects (the scans|them)/, file)
  }
})

test('the 4D callback default is the HTTPS page origin, which needs no LISTEN_HOST, so the docs pair LISTEN_HOST with an http base only', async () => {
  // The default (server/main.ts) is the page origin: ALLOWED_ORIGIN_PREFIX, the Tailscale name over https unless set, on
  // VITE_PORT, 5173 unless set. Vite forwards /sessions from there to the API. It is not the API's own port, which speaks
  // plain HTTP, so an https:// base there fails its TLS handshake (listen_host_server.test.ts). If this default changes,
  // so must the texts below.
  const main = await read('server/main.ts')
  const body = /function person4dCallbackBase\(\): string \{([\s\S]*?)\n\}/.exec(main)?.[1]
  assert(body, 'server/main.ts no longer has person4dCallbackBase in the shape this test reads')
  assertMatch(body, /\n {2}return viteBaseUrlFromEnv\(\)$/)
  assert(!body.includes('${PORT}'), 'the default names the API\'s own port again')
  const pageOrigin = /function viteBaseUrlFromEnv\(\): string \{([\s\S]*?)\n\}/.exec(main)?.[1]
  assert(pageOrigin, 'server/main.ts no longer has viteBaseUrlFromEnv in the shape this test reads')
  assertMatch(pageOrigin, /new URL\(ALLOWED_ORIGIN_PREFIX\)/)
  assertMatch(pageOrigin, /if \(!url\.port\) url\.port = VITE_PORT/)
  assertMatch(pageOrigin, /`https:\/\/\$\{TAILSCALE_HOSTNAME\}:\$\{VITE_PORT\}`/)
  assertMatch(main, /const VITE_PORT = process\.env\.VITE_PORT \?\? '5173'/)
  assertMatch(main, /const ALLOWED_ORIGIN_PREFIX = process\.env\.ALLOWED_ORIGIN_PREFIX \?\? `https:\/\/\$\{TAILSCALE_HOSTNAME\}`/)

  const envCallback = envComment(await read('.env.example'), 'FDANYONE_CALLBACK_BASE')
  const pipelineRow = await tableRow('docs/pipelines/4d-person.md', 'FDANYONE_CALLBACK_BASE')
  assertStringIncludes(envCallback, 'Unset, it is the HTTPS page origin, https://<this server\'s Tailscale name>:5173')
  assertStringIncludes(pipelineRow, '| the HTTPS page origin, `https://<host>:5173` |')
  for (const [where, text] of [['.env.example', envCallback], ['4d-person.md', pipelineRow]]) {
    // The page origin, which Vite forwards /sessions from, is the default.
    assertMatch(text, /https:\/\/[^\s`]+:5173/, where)
    assert(!/fails every fetch|Set it whenever/.test(text), `${where} still says the default fails`)
    // LISTEN_HOST comes up only as not needed, or beside an http base on the API's port.
    for (const sentence of sentences(text).filter((s) => s.includes('LISTEN_HOST'))) {
      assert(/no `?LISTEN_HOST`?/.test(sentence) || sentence.includes('http://'), `${where}: ${sentence}`)
    }
  }
  // The texts that send the callback to port 8000 name it over http.
  const listenComment = envComment(await read('.env.example'), 'LISTEN_HOST')
  const reach = paragraph(await read('docs/operations/DEPLOY.md'), '**Who can reach the API.**')
  for (const [where, text] of [['.env.example LISTEN_HOST', listenComment], ['DEPLOY.md', reach]]) {
    const callback = sentences(text).filter((s) => s.includes('FDANYONE_CALLBACK_BASE'))
    assertEquals(callback.length, 1, where)
    assertMatch(callback[0] ?? '', /FDANYONE_CALLBACK_BASE[^.]*? is `?http:\/\//, where)
  }
})

test('sign-in through Vite comes back to the page the phone opened, and the APP_BASE_URL examples are that HTTPS page origin, not the API\'s own port', async () => {
  // Vite forwards /authenticate with the page's host (xfwd), and unset, APP_BASE_URL gives way to the origin a proxy on
  // this machine forwarded (resolveBaseUrl, server/forwarded.ts); sign_in_vite_server.test.ts signs in that way. If the
  // proxy stops forwarding the page's host, revisit the comments below.
  const config = await read('vite.config.ts')
  const routes = /const PROXIED_ROUTES = \[([\s\S]*?)\]/.exec(config)?.[1]
  assert(routes, 'vite.config.ts no longer lists PROXIED_ROUTES in the shape this test reads')
  assertMatch(routes, /^\s*'\/authenticate',/m, 'Vite forwards /authenticate')
  assertMatch(config, /\bxfwd: true\b/, 'Vite no longer forwards the page\'s host: revisit the APP_BASE_URL comments in both env example files')
  const resolveBaseUrl = /export function resolveBaseUrl\([^)]*\): string \{([\s\S]*?)\n\}/.exec(await read('server/portal_auth.ts'))?.[1]
  assert(resolveBaseUrl, 'server/portal_auth.ts no longer has resolveBaseUrl in the shape this test reads')
  assertMatch(resolveBaseUrl, /publicBaseUrl[\s\S]*forwarded\.read\(c\)\.origin/)

  const vitePort = /const VITE_PORT = Number\(process\.env\.VITE_PORT \?\? (\d+)\)/.exec(config)?.[1]
  assert(vitePort, 'vite.config.ts no longer gives VITE_PORT a default in the shape this test reads')
  // The systemd units' env file is seeded from deploy/cscan.env.example, with __HOSTNAME__ filled in on every line,
  // comments included.
  assertStringIncludes(await read('scripts/install-services.sh'), 's|__HOSTNAME__|$HOSTNAME_TS|g')
  for (const file of ['.env.example', 'deploy/cscan.env.example']) {
    const env = await read(file)
    const example = /^#APP_BASE_URL=(.*)$/m.exec(env)?.[1]?.replaceAll('__HOSTNAME__', 'box.example.ts.net')
    assert(example, `${file} has no #APP_BASE_URL= line`)
    assertEquals(new URL(example).protocol, 'https:', `${file}: the page origin is HTTPS`)
    assertEquals(new URL(example).port, vitePort, `${file}: Vite's port, which forwards /authenticate, and not the API's own 8000, which speaks plain HTTP`)
    const comment = envComment(env, 'APP_BASE_URL')
    assertStringIncludes(comment, 'which forwards the page\'s host', file)
    assertStringIncludes(comment, 'LISTEN_HOST', file)
    assertStringIncludes(comment, 'set it to the HTTPS page origin', file)
    assert(!/sends no X-Forwarded-Host|Whenever sign-in is on/.test(comment), `${file} still says Vite sends no host`)
  }
})
