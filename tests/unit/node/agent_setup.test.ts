/**
 * The setup snippets the "Connect an AI agent" page hands out (src/agents/agent-setup.ts): each one parses, carries
 * the endpoint and the key where its client reads them, and says plainly whether it works on a tailnet. The page itself
 * (src/agents/agents-page.ts) is run in a stand-in DOM (./support/fake-event-dom.ts) for what it keeps off the screen
 * and what it sends.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/agent_setup.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addressReach, AGENT_CLIENTS, agentEndpoint, agentSetup, maskKey, MCP_REMOTE_PACKAGE } from '../../../src/agents/agent-setup.ts'
import { agentsPageHref } from '../../../src/viewer/agents-link.ts'
import { FakeEvent, FakeWindow, type FakeElement } from './support/fake-event-dom.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const URL_ = 'https://scan-host.example.ts.net:5173/api/mcp'
const KEY = 'viewer-1111aaaa-2222-3333-4444-555566667777,viewer-8888bbbb-9999-0000-1111-222233334444'
const input = { url: URL_, key: KEY }

test('Claude Code: one command with the URL and the Bearer header', () => {
  const setup = agentSetup('claude-code', input)
  assert.equal(setup.snippet, `claude mcp add --transport http --scope user companion-scan "${URL_}" --header "Authorization: Bearer ${KEY}"`)
  assert.equal(setup.worksOnTailnet, true)
})

test('Claude Desktop: an mcpServers entry that runs the pinned bridge, with the key in env', () => {
  const config = JSON.parse(agentSetup('claude-desktop', input).snippet) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }
  const entry = config.mcpServers['companion-scan']!
  assert.equal(entry.command, 'npx')
  assert.deepEqual(entry.args, ['-y', MCP_REMOTE_PACKAGE, URL_, '--header', 'Authorization:${AUTH_HEADER}'])
  assert.equal(entry.env['AUTH_HEADER'], `Bearer ${KEY}`)
  assert.match(MCP_REMOTE_PACKAGE, /^mcp-remote@\d+\.\d+\.\d+$/, 'pinned to an exact version')
})

test('Claude Desktop allows plain http only when the address is not this computer, and says the key is in clear', () => {
  const lan = agentSetup('claude-desktop', { url: 'http://192.168.1.20:8000/api/mcp', key: KEY })
  const args = (JSON.parse(lan.snippet) as { mcpServers: Record<string, { args: string[] }> }).mcpServers['companion-scan']!.args
  assert.equal(args.at(-1), '--allow-http')
  assert.ok(lan.notes.some((note) => note.includes('unencrypted')))
  for (const url of ['http://localhost:8000/api/mcp', 'http://127.0.0.1:8000/api/mcp', URL_]) {
    const setup = agentSetup('claude-desktop', { url, key: KEY })
    assert.ok(!setup.snippet.includes('--allow-http'), url)
  }
})

test('Cursor and VS Code: a url entry with the Bearer header, each in its own file shape', () => {
  const cursor = JSON.parse(agentSetup('cursor', input).snippet) as { mcpServers: Record<string, { url: string; headers: Record<string, string> }> }
  assert.deepEqual(cursor.mcpServers['companion-scan'], { url: URL_, headers: { Authorization: `Bearer ${KEY}` } })
  const code = JSON.parse(agentSetup('vscode', input).snippet) as { servers: Record<string, { type: string; url: string; headers: Record<string, string> }> }
  assert.deepEqual(code.servers['companion-scan'], { type: 'http', url: URL_, headers: { Authorization: `Bearer ${KEY}` } })
  assert.equal(agentSetup('other', input).snippet, `URL: ${URL_}\nHeader: Authorization: Bearer ${KEY}`)
})

test('who can reach an address is read from its host', () => {
  const cases: Array<[string, ReturnType<typeof addressReach>]> = [
    ['https://localhost:5173/api/mcp', 'this-computer'],
    ['http://127.0.0.1:8000/api/mcp', 'this-computer'],
    ['http://[::1]:8000/api/mcp', 'this-computer'],
    ['https://scan-host.example.ts.net:5173/api/mcp', 'tailnet'],
    ['http://100.101.102.103:8000/api/mcp', 'tailnet'],
    ['http://100.20.0.1:8000/api/mcp', 'public'],
    ['http://192.168.1.20:8000/api/mcp', 'local-network'],
    ['http://172.20.0.4:8000/api/mcp', 'local-network'],
    ['http://ci-web-xr-scan:8000/api/mcp', 'local-network'],
    ['https://scan.example.com/api/mcp', 'public'],
  ]
  for (const [url, reach] of cases) assert.equal(addressReach(url), reach, url)
})

test('a key can be hidden in the steps that carry it outside the snippet', () => {
  const step = agentSetup('openclaw', input).steps[0]!
  assert.ok(!maskKey(step, KEY).includes(KEY))
  assert.ok(maskKey(step, KEY).includes('COMPANION_SCAN_KEY=••••••••'))
  assert.equal(maskKey('no key here', ''), 'no key here')
})

test('ChatGPT uses a separate HTTPS bridge and keeps Scan keys out of the setup and URLs', () => {
  const setup = agentSetup('chatgpt', { ...input, url: URL_ + '?token=legacy#secret', place: 'project-game-room' })
  assert.match(setup.snippet, /SCAN_VIEWER_FILE="\$HOME\/.companion-scan\/chatgpt.viewer"/)
  assert.ok(setup.snippet.includes(`SCAN_MCP_URL="${URL_}"`))
  assert.match(setup.snippet, /SCAN_PLACE="project-game-room"/)
  assert.match(setup.snippet, /SCAN_BRIDGE_ORIGIN="https:\/\/bridge.example.com"/)
  assert.match(setup.snippet, /node scripts\/scan-chatgpt.ts$/)
  assert.ok(!JSON.stringify(setup).includes(KEY))
  assert.doesNotMatch(JSON.stringify(setup), /legacy|secret|\?token=|No authentication/)
  assert.match(setup.steps.join(' '), /OAuth/)
  assert.equal(setup.worksOnTailnet, true)
  const bad = agentSetup('chatgpt', { ...input, url: 'http://user:pass@scan.local/api/mcp', place: '$(whoami)' })
  assert.doesNotMatch(bad.snippet, /user:pass|scan.local|whoami/)
  assert.doesNotMatch(agentSetup('chatgpt', { ...input, url: 'https://scan.test/$(whoami)/api/mcp' }).snippet, /whoami/)
  assert.match(bad.snippet, /<place-slug>/)
  assert.match(agentSetup('chatgpt', { ...input, url: 'http://127.0.0.1:8000/scan/api/mcp' }).snippet, /127.0.0.1:8000\/scan\/api\/mcp/)
})

test('Hermes: an mcp_servers block like the one CI-Hermes writes for the Hub', () => {
  const lines = agentSetup('hermes', input).snippet.split('\n')
  assert.deepEqual(lines, [
    'mcp_servers:',
    '  companion_scan:',
    `    url: "${URL_}"`,
    '    headers:',
    `      Authorization: "Bearer ${KEY}"`,
    '    timeout: 180',
    '    connect_timeout: 60',
  ])
})

test('OpenClaw: an mcp.servers entry whose header names an environment variable, never the key', () => {
  const setup = agentSetup('openclaw', input)
  const config = JSON.parse(setup.snippet) as { mcp: { servers: Record<string, { url: string; transport: string; headers: Record<string, string> }> } }
  const entry = config.mcp.servers['companion-scan']!
  assert.equal(entry.url, URL_)
  assert.equal(entry.transport, 'streamable-http')
  assert.equal(entry.headers['Authorization'], 'Bearer ${COMPANION_SCAN_KEY}')
  assert.ok(!setup.snippet.includes(KEY), 'the key stays out of openclaw.json')
  assert.ok(setup.steps[0]!.includes(`COMPANION_SCAN_KEY=${KEY}`))
})

test('every client has a title, where it goes and steps, and a value that cannot be quoted safely is refused', () => {
  for (const client of AGENT_CLIENTS) {
    const setup = agentSetup(client, input)
    assert.ok(setup.title && setup.where && setup.steps.length > 0, client)
  }
  assert.throws(() => agentSetup('claude-code', { url: URL_, key: 'a"b' }))
})

test("the Share menu retains an explicit editor link without copying generated credentials", () => {
  assert.equal(
    agentsPageHref({ editor: 'https://h.ts.net:5173/editor?world=home&token=editor-1', viewer: 'https://h.ts.net:5173/editor?world=home&token=viewer-1' }),
    '/agents.html?world=home',
  )
  assert.equal(agentsPageHref({ viewer: 'https://h.ts.net:5173/editor?world=home&token=viewer-1' }), '/agents.html?world=home')
  assert.equal(agentsPageHref({ editor: '/editor?world=home&token=editor-1' }, '?world=home&token=editor-1'), '/agents.html?world=home&token=editor-1')
  assert.equal(agentsPageHref(null), '/agents.html')
  assert.equal(agentsPageHref({ editor: 'not a link' }), '/agents.html')
})

test('the endpoint is on the Scan server the page talks to: its own origin in a browser, the one set in the app', () => {
  // A browser: the server serves the page. apiBase() is ''.
  assert.equal(agentEndpoint('', 'https://scan-host.example.ts.net:5173/agents.html?world=w1&token=t1'), 'https://scan-host.example.ts.net:5173/api/mcp')
  // The Android app: the page is the app's own bundle, which no agent can reach. The server set in the app is named.
  assert.equal(agentEndpoint('https://scan-host.example.ts.net', 'https://localhost/agents.html?world=w1'), 'https://scan-host.example.ts.net/api/mcp')
  // iOS serves its bundle from capacitor://localhost.
  assert.equal(agentEndpoint('https://scan-host.example.ts.net:8443', 'capacitor://localhost/agents.html'), 'https://scan-host.example.ts.net:8443/api/mcp')
  // The path follows the base as resolveApiUrl() puts it, so the endpoint is on the server the reads go to.
  assert.equal(agentEndpoint('https://scan-host.example.ts.net/scan', 'https://localhost/agents.html'), 'https://scan-host.example.ts.net/scan/api/mcp')
})

test('source shape: the page reads the Scan server through apiUrl() signed in as the app is; Back opens the editor file', () => {
  const page = readFileSync(join(ROOT, 'src/agents/agents-page.ts'), 'utf8')
  assert.match(page, /const endpoint = agentEndpoint\(apiBase\(\), location\.href\)/)
  assert.doesNotMatch(page, /location\.origin\}\/api/, 'no endpoint built from the page\'s own origin')
  assert.match(page, /fetch\(apiUrl\(withToken\(path\)\), \{ credentials: apiCredentials\(\) \}\)/)
  assert.match(page, /^import '\.\.\/shared\/shell-sign-in\.ts'$/m, 'the app\'s Bearer token rides on the reads')
  assert.match(page, /withToken\(editorPath\(/, 'Back opens viewer.html in the app, where /editor is not rewritten')
  assert.match(page, /^back\.href = pageWorld \? .+ : editorPath\(\)$/m, 'with no Place too, not left at agents.html\'s /editor')
  // Reading and issuing grants use a Place token. Filing sends only the app session. Sending to Memory carries the Place
  // token in the path it is given (src/ui/fp/memory-keep.ts). MCP uses the selected endpoint.
  const fetches = [...page.matchAll(/\bfetch\(([^,)]+)/g)].map((m) => m[1])
  assert.deepEqual(fetches, ['apiUrl(withToken(path', 'apiUrl(withToken(path', 'apiUrl(path', 'apiUrl(path'])
  for (const call of page.matchAll(/\b(?:probeAgentAccess|mcpCall)\(([^,)]*)/g)) assert.equal(call[1], 'endpoint')
  const check = ['agent-check.ts', 'mcp-call.ts'].map(file => readFileSync(join(ROOT, 'src/agents', file), 'utf8')).join('\n')
  assert.deepEqual([...check.matchAll(/\bfetchFn\(([^,)]+)/g)].map((m) => m[1]), ['endpoint', 'endpoint'])
})

test('the server lets the page send MCP-Protocol-Version from another origin, as its test does after initialize', () => {
  const server = readFileSync(join(ROOT, 'server/main.ts'), 'utf8')
  assert.match(server, /allowHeaders: \['Content-Type', 'Authorization', 'MCP-Protocol-Version', 'Idempotency-Key', 'X-Scan-Owner'\]/)
  assert.match(readFileSync(join(ROOT, 'src/agents/mcp-call.ts'), 'utf8'), /'MCP-Protocol-Version': protocol/)
})

test('source shape: the page is built, served beside the editor, and linked from its Share', () => {
  const vite = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')
  assert.match(vite, /agents: path\.resolve\(process\.cwd\(\), 'agents\.html'\)/)
  assert.match(vite, /'\/api\/mcp'/, 'the dev and preview servers pass the endpoint through')
  const page = readFileSync(join(ROOT, 'agents.html'), 'utf8')
  assert.match(page, /src="\/src\/agents\/agents-page\.ts"/)
  const viewer = readFileSync(join(ROOT, 'src/viewer/viewer.ts'), 'utf8')
  assert.match(viewer, /agentsHref = agentsPageHref\(/)
  assert.match(viewer, /\n    askHref: agentsHref,\n/, 'the editor hands Share the page in a browser and in the apps alike')
  const share = readFileSync(join(ROOT, 'src/ui/fp/share.ts'), 'utf8')
  assert.match(share, /if \(host\.askHref && !isNativeShell\(\)\) \{\n\s+doc\.defaultView\?\.open\(host\.askHref/, 'a browser opens it in a tab of its own')
})

// ─── The page, run ───────────────────────────────────────────────────────────

const ORIGIN = 'https://scan.example'
/** A made-up view token. */
const PLACE_KEY = 'viewer-facts-0001'

async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !done(); turn++) await new Promise((resolve) => setImmediate(resolve))
}

interface PageOptions {
  /** What `GET /worlds` answers. */
  worlds?: unknown[]
  /** The page's address after `agents.html`. */
  search?: string
  /**
   * `off`: `/api/mcp` is not there, as with agent access off. `sign-in`: a login page stands in front of `/api/mcp`, as a
   * Companion Hub's does for a request with no cookie, while agent access is on.
   */
  mcp?: 'on' | 'off' | 'sign-in'
  /** What the Place's members answer says of AGENT_MCP_PRIVATE=1: left out, as a server from before the field does. */
  agentPrivate?: boolean
  /** `refused`: the members answer is a 403, so the page never learns how the server runs. */
  members?: 'refused'
  /** What the server answers one request with, where the test has an answer of its own. */
  answer?: (path: string, method?: string) => Promise<Response | undefined>
  /** When the page has done what the test looks at. */
  ready?: (byId: (id: string) => FakeElement) => boolean
}

/**
 * agents-page.ts loaded into a stand-in DOM that has agents.html's elements, opened from the editor of the one Place on
 * a Scan server, at an address with no clipboard. `copy` names this test's own instance of the module. `signIn` is what
 * the server's `GET /authenticate/status` says, if it answers. `options` changes the server or the address.
 */
async function agentsPage(t: TestContext, copy: string, signIn?: boolean, options: PageOptions = {}) {
  const doc = new FakeWindow().document
  Object.assign(doc, { defaultView: { navigator: {} } })
  const add = (id: string, tag = 'div', parent: FakeElement = doc.body): FakeElement => {
    const element = doc.createElement(tag)
    element.id = id
    parent.appendChild(element)
    return element
  }
  for (const id of ['places', 'client-tabs', 'client-where', 'client-steps', 'client-notes', 'test-result', 'server-status', 'endpoint', 'questions']) add(id)
  for (const name of ['grant-result','grant-list','place-preview','scan-preview','grant-hint','test-hint']) add(name)
  for (const name of ['agent-part','setup-part','ask-part','memory-way','memory-heading','memory-line','memory-goes','memory-stop','memory-result']) add(name)
  add('memory-turn-on','button')
  add('grant-days','select').value = '7'
  add('grant-scope','select').value = 'facts'
  add('grant-create','button').disabled = true
  add('client-snippet', 'pre').className = 'masked' // as agents.html ships it
  add('back-to-editor', 'a')
  const row = add('snippet-row')
  add('copy-snippet', 'button', row).disabled = true
  add('copy-private-key', 'button', row).disabled = true
  add('reveal-snippet', 'button', row)
  add('test-connection', 'button').disabled = true
  add('private-keys-note', 'li')
  for (const id of ['connections-part', 'connections-hint']) add(id)
  // As in agents.html, where the list of connections stands among the steps for a key.
  doc.getElementById('agent-part')!.append(doc.getElementById('grant-list')!)

  const asked: Array<{ url: string; init?: RequestInit }> = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), init })
    const path = new URL(String(input), ORIGIN).pathname
    const answer = await options.answer?.(path, init?.method)
    if (answer) return answer
    if (path === '/worlds') return Response.json(options.worlds ?? [{ shareSlug: 'home', name: 'Home', projectId: 'proj-home', scanCount: 1 }])
    if (path === '/authenticate/status' && signIn !== undefined) return Response.json({ enabled: signIn })
    if (path === '/worlds/home/members') {
      if (init?.method === 'POST') return Response.json({ token: PLACE_KEY, member: { agentScope: 'facts', expiresAt: '2099-01-01' } })
      if (options.members === 'refused') return Response.json({ error: 'Forbidden' }, { status: 403 })
      return Response.json({ enabled: options.mcp !== 'off', assigned: true, scans: 1, members: [],
        ...(options.agentPrivate === undefined ? {} : { agentPrivate: options.agentPrivate }) })
    }
    if (options.mcp === 'off') return Response.json({ error: 'Not found' }, { status: 404 })
    if (options.mcp === 'sign-in' && path === '/api/mcp') return new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } })
    // What /api/mcp says to a request with no key.
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Companion Scan needs a key.' } }, { status: 401 })
  })
  const scope = globalThis as { document?: unknown; location?: unknown }
  const before = { document: scope.document, location: scope.location }
  scope.document = doc
  scope.location = new URL(`${ORIGIN}/agents.html${options.search ?? '?world=home&token=editor-key-0001'}`)
  t.after(() => Object.assign(scope, before))

  await import(`../../../src/agents/agents-page.ts?${copy}`)
  const byId = (id: string): FakeElement => doc.getElementById(id)!
  await until(() => options.ready ? options.ready(byId) : !byId('grant-create').disabled && byId('server-status').children.length > 0)
  assert.equal(byId('copy-snippet').disabled, true)
  assert.equal(asked.some(r => r.url.includes('/share')), false)
  return { doc, byId, asked }
}

test('the page keeps the key off the screen until it is shown, in the steps and in a field for a copy by hand', async (t) => {
  const { doc, byId } = await agentsPage(t, 'key')
  // OpenClaw's first step is the one that carries the key.
  byId('client-tabs').children.find((tab) => tab.textContent === 'OpenClaw')!.click()
  byId('grant-create').click()
  await until(() => !byId('copy-snippet').disabled)
  const steps = byId('client-steps')
  const fields = () => doc.body.byClass('copy-fallback')

  assert.equal(byId('copy-private-key').disabled, false)
  byId('copy-private-key').click()
  await until(() => fields().length > 0)
  assert.deepEqual(fields().map(box => box.className), ['copy-fallback is-secret'])
  assert.match(steps.textContent, /COMPANION_SCAN_KEY=••••••••/)
  assert.equal(steps.textContent.includes(PLACE_KEY), false)
  byId('copy-snippet').click()
  await until(() => fields().length > 0)
  assert.deepEqual(fields().map((box) => box.className), ['copy-fallback is-secret'])

  byId('reveal-snippet').click()
  assert.ok(steps.textContent.includes(`COMPANION_SCAN_KEY=${PLACE_KEY}`), 'shown when asked for')
  byId('copy-snippet').click()
  await until(() => fields().length > 0)
  assert.deepEqual(fields().map((box) => box.className), ['copy-fallback'], 'nothing to blur while the key is on show')

  byId('reveal-snippet').click()
  assert.equal(steps.textContent.includes(PLACE_KEY), false, 'and hidden again')
})

// The editor link this page was opened with is no owner's, so nobody here may revoke (canRevoke is not in the answer).
const PREVIEW = 'Home · 1 scans · '

test('with sign-in off, revoking is said to need sign-in: nothing there hands out the owner\'s link', async (t) => {
  const { byId, asked } = await agentsPage(t, 'sign-in-off', false)
  await until(() => byId('place-preview').textContent.startsWith(PREVIEW))
  assert.equal(byId('place-preview').textContent, PREVIEW + 'Revoking a connection needs sign-in, which is off on this server. Each one ends on its date.')
  const status = asked.map((request) => new URL(request.url, ORIGIN)).find((url) => url.pathname === '/authenticate/status')
  assert.ok(status, 'the server is asked whether sign-in is on')
  assert.equal(status.search, '', 'with no Place token')
})

test('with sign-in on, or no answer about it, the page still names the Place owner', async (t) => {
  for (const [copy, signIn] of [['sign-in-on', true], ['sign-in-unknown', undefined]] as const) {
    await t.test(copy, async (t) => {
      const { byId } = await agentsPage(t, copy, signIn)
      await until(() => byId('place-preview').textContent.startsWith(PREVIEW))
      assert.equal(byId('place-preview').textContent, PREVIEW + 'The Place owner can revoke connections.')
    })
  }
})

test('the access check sends no cookies, so a sign-in in front of the server is not passed as an agent cannot', async (t) => {
  const { byId, asked } = await agentsPage(t, 'probe')
  const probes = asked.filter((request) => request.url === `${ORIGIN}/api/mcp`)
  assert.equal(probes.length, 1)
  assert.equal(probes[0]!.init?.credentials, 'omit')
  assert.equal(new Headers(probes[0]!.init?.headers).has('Authorization'), false, 'and no key')
  assert.equal(byId('server-status').children[0]!.textContent, 'Agent access is on')
})

test('the note on AGENT_MCP_PRIVATE=1 goes only when the server says it runs with it', async (t) => {
  // With AGENT_MCP=1 alone a view-only link still opens /api/mcp, so the note still applies.
  const previewed = (byId: (id: string) => FakeElement) => byId('server-status').children.length > 0 && byId('place-preview').textContent.length > 0
  for (const [copy, options, title, hidden] of [
    ['note-off', { mcp: 'off', agentPrivate: false }, 'Other assistants are off on this server', false],
    ['note-agent-mcp', { mcp: 'on', agentPrivate: false }, 'Agent access is on', false],
    ['note-private', { mcp: 'on', agentPrivate: true }, 'Agent access is on', true],
    // The check can't see past a sign-in. The Place's members answer, read with the page's own sign-in, still says.
    ['note-private-sign-in', { mcp: 'sign-in', agentPrivate: true }, 'A sign-in stands in front of this address', true],
    ['note-agent-mcp-sign-in', { mcp: 'sign-in', agentPrivate: false }, 'A sign-in stands in front of this address', false],
    // When the page can't learn how the server runs, the note stays, as it always did.
    ['note-older-server', { mcp: 'on' }, 'Agent access is on', false],
    ['note-members-refused', { mcp: 'on', members: 'refused' }, 'Agent access is on', false],
  ] as const) {
    await t.test(copy, async (t) => {
      const { byId } = await agentsPage(t, copy, undefined, { ...options, ready: previewed })
      assert.equal(byId('server-status').children[0]!.textContent, title)
      assert.equal(byId('private-keys-note').hidden, hidden)
    })
  }
})

test('the note stays gone once the server has said it runs with AGENT_MCP_PRIVATE=1, also on a Place that is refused', async (t) => {
  const worlds = [{ shareSlug: 'home', name: 'Home', projectId: 'proj-home', scanCount: 1 }, { shareSlug: 'attic', name: 'Attic', projectId: 'proj-attic', scanCount: 1 }]
  const previewed = (byId: (id: string) => FakeElement) => byId('server-status').children.length > 0 && byId('place-preview').textContent.length > 0
  const { byId } = await agentsPage(t, 'note-latched', undefined, { worlds, agentPrivate: true, ready: previewed })
  assert.equal(byId('private-keys-note').hidden, true)
  // The editor link opens Home only: the members answer of Attic is refused.
  const attic = byId('places').byClass('place')[1]!.children[0]!
  Object.assign(attic, { checked: true })
  attic.dispatchEvent(new FakeEvent('change'))
  const refused = () => byId('place-preview').textContent.startsWith('Open this Place as its owner or editor')
  await until(refused)
  assert.equal(refused(), true)
  assert.equal(byId('private-keys-note').hidden, true)
})

test('the Memory card goes until it names the Place that was chosen, and Turn on is for the Place it names', async (t) => {
  const worlds = [{ shareSlug: 'home', name: 'Home', projectId: 'proj-home', scanCount: 1 }, { shareSlug: 'attic', name: 'Attic', projectId: 'proj-attic', scanCount: 1 }]
  const turnedOn: string[] = []
  let memoryAnswers = Promise.resolve()
  const { byId } = await agentsPage(t, 'memory-place', undefined, { worlds, answer: async (path, method) => {
    if (path === '/memory/status') {
      await memoryAnswers
      return Response.json({ enabled: true })
    }
    if (!path.endsWith('/memory-keep')) return undefined
    if (method === 'POST') turnedOn.push(path)
    return Response.json({ on: turnedOn.includes(path), sent: 0, scans: 1 })
  } })
  const card = byId('memory-way')
  const names = (place: string) => byId('memory-heading').textContent.includes(place)
  await until(() => names('Home'))
  assert.notEqual(card.style['visibility'], 'hidden')

  let answer!: () => void
  memoryAnswers = new Promise((resolve) => { answer = resolve })
  const attic = byId('places').byClass('place')[1]!.children[0]!
  Object.assign(attic, { checked: true })
  attic.dispatchEvent(new FakeEvent('change'))
  assert.equal(card.style['visibility'], 'hidden', 'the card still names Home')
  byId('memory-turn-on').click()
  await until(() => turnedOn.length > 0)
  assert.deepEqual(turnedOn, ['/worlds/home/memory-keep'], 'and a press would be for Home')

  answer()
  await until(() => names('Attic'))
  assert.notEqual(card.style['visibility'], 'hidden')
  byId('memory-turn-on').click()
  await until(() => turnedOn.length > 1)
  assert.deepEqual(turnedOn, ['/worlds/home/memory-keep', '/worlds/attic/memory-keep'])
})

test('with agent access off, the page shows the keys made before, with Revoke for the owner', async (t) => {
  Object.assign(globalThis, { confirm: () => true })
  t.after(() => { delete (globalThis as { confirm?: unknown }).confirm })
  const members = [{ memberId: 'k1', label: 'Old laptop', agentScope: 'facts', expiresAt: '2099-01-01' }]
  const { byId } = await agentsPage(t, 'connections-off', undefined, {
    mcp: 'off',
    answer: async (path) => path === '/worlds/home/members' ? Response.json({ enabled: false, assigned: true, scans: 1, canRevoke: true, members })
      : path === '/worlds/home/members/k1/revoke' ? Response.json({ revoked: true }) : undefined,
    ready: (byId) => byId('server-status').children.length > 0 && byId('grant-list').children.length > 0,
  })
  const revoke = byId('grant-list').children[0]!.children[0]!
  assert.equal(revoke.textContent, 'Revoke')
  for (let part = revoke; part !== byId('places').parentNode; part = part.parentNode as FakeElement) assert.equal(part.hidden, false, `${part.id} is on the page`)
  assert.match(byId('connections-hint').textContent, /You can revoke connections below\.$/)
  assert.equal(byId('agent-part').hidden, true, 'the steps for a new key are not')

  members.length = 0
  ;(revoke as unknown as { onclick: () => void }).onclick()
  await until(() => byId('grant-list').textContent === 'No connections yet.')
  assert.equal(byId('grant-list').textContent, 'No connections yet.')
  assert.equal(byId('connections-hint').textContent, '', 'nothing is left to revoke')
})

test('until a named Place is listed, step 1 says to open one in the editor and a world with nothing in it is not listed', async (t) => {
  const DEFAULT_EMPTY = { shareSlug: 'default', name: 'Default World Scan', projectId: null, scanCount: 0 }
  const HINT = 'Open a Place in the editor and choose Share > Ask an AI.'
  const listed = (byId: (id: string) => FakeElement) => ({
    hint: byId('places').byClass('hint').map(hint => hint.textContent),
    places: byId('places').byClass('place').map(place => place.textContent),
  })
  const loaded = (byId: (id: string) => FakeElement) => byId('places').children.length > 0 && byId('server-status').children.length > 0
  for (const [copy, worlds, search, want] of [
    // A new server: GET /worlds answers the legacy default world it makes for an empty folder.
    ['places-new', [DEFAULT_EMPTY], '', { hint: [HINT], places: [] }],
    // Places in the registry whose worlds are not made yet: only the scans to file in one.
    ['places-unopened', [{ ...DEFAULT_EMPTY, scanCount: 1 }, { shareSlug: 'project-proj-default', name: 'Unassigned', projectId: 'proj-default', scanCount: 1 }], '',
      { hint: [HINT], places: ['Default World Scan1 scan', 'Unassigned1 scan'] }],
    ['places-named', [{ shareSlug: 'project-proj-1', name: 'Test flat', projectId: 'proj-1', scanCount: 3 }, DEFAULT_EMPTY], '',
      { hint: [], places: ['Test flat3 scans'] }],
    // A world stored before its scans came: GET /worlds counts them in scanCountTotal until the world is next read.
    ['places-not-taken-in', [{ ...DEFAULT_EMPTY, scanCountTotal: 2 }], '', { hint: [HINT], places: ['Default World Scan2 scans'] }],
    // Opened from the editor's Share > Ask an AI on the scans to file: the next step is the move, not the editor.
    ['places-from-editor', [{ ...DEFAULT_EMPTY, scanCount: 1 }], '?world=default', { hint: [], places: ['Default World Scan1 scan'] }],
    // Opened on a world with nothing to file: another world's scans are not this one's next step.
    ['places-from-editor-empty', [{ ...DEFAULT_EMPTY, scanCount: 1 }, { shareSlug: 'project-proj-default', name: 'Unassigned', projectId: 'proj-default', scanCount: 0 }],
      '?world=project-proj-default', { hint: [HINT], places: ['Default World Scan1 scan', 'Unassigned0 scans'] }],
  ] as const) {
    await t.test(copy, async (t) => {
      const { byId } = await agentsPage(t, copy, undefined, { worlds: [...worlds], search, ready: loaded })
      assert.deepEqual(listed(byId), want)
    })
  }
})

test('OpenCode v2 uses mcp.servers and reads the secret from the agent environment', () => {
  const setup = agentSetup('opencode', input)
  const entry = JSON.parse(setup.snippet).mcp.servers['companion-scan']
  assert.deepEqual(entry, { type: 'remote', url: URL_, oauth: false, headers: { Authorization: 'Bearer {env:COMPANION_SCAN_KEY}' } })
  assert.ok(!setup.snippet.includes(KEY))
  assert.ok(setup.steps[0]!.includes(KEY))
})

test('a Hub setup can pin its own browser origin to a separate HTTPS tailnet MCP listener', () => {
  const web = 'https://scan.example.org'
  const page = web + '/agents.html?endpoint=https://wrong.example.org&token=test'
  const vpn = 'https://scan.example.ts.net:18444'
  assert.equal(agentEndpoint('', page, web, vpn), vpn + '/api/mcp')
  assert.equal(agentEndpoint('', page, 'https://other.example.org', vpn), web + '/api/mcp')
  assert.equal(agentEndpoint('https://another.example.org', page, web, vpn), 'https://another.example.org/api/mcp')
  for (const invalid of ['http://scan.example.ts.net', 'https://public.example.org', 'bad', vpn + '?token=X',
    vpn + '/another', 'https://user@scan.example.ts.net', 'https://scan.example.ts.net.invalid']) {
    assert.equal(agentEndpoint('', page, web, invalid), web + '/api/mcp')
  }
})
