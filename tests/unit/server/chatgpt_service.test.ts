/** Service-mode regression at the CLI boundary. Only the Scan inventory upstream is a stub. */
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { serviceFiles } from '../../../server/agent_mcp/bridge_service.ts'
import { CHATGPT_CALLBACK, CHATGPT_CLIENT } from '../../../server/agent_mcp/chatgpt_bridge.ts'

const run = promisify(execFile)
const cli = fileURLToPath(new URL('../../../scripts/scan-chatgpt.ts', import.meta.url))
const unix = { skip: process.platform === 'win32', timeout: 45_000 }
const host = 'bridge.example.test'
const origin = 'https://' + host
const place = 'project-game-room'
const viewer = 'viewer-facts-ff161235-65a9-4417-9198-a519389a1484'
const client = { client_id: CHATGPT_CLIENT, resource: origin + '/mcp' }
const version = '2026-07-28'

async function directory(t: TestContext) {
  // Keep control.sock below the Unix pathname limit even on macOS with a long TMPDIR.
  const home = await mkdtemp('/tmp/scan-bridge-')
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

test('service mode rejects shared directories, shared credentials and symlinked state', unix, async t => {
  const home = await directory(t)
  const state = join(home, 'sessions.json')
  const key = join(home, 'viewer')
  await chmod(home, 0o750)
  assert.throws(() => serviceFiles(home), /owner-only/)
  await chmod(home, 0o700)
  const files = serviceFiles(home)
  await writeFile(key, viewer, { mode: 0o600 })
  await chmod(key, 0o640)
  const env = { SCAN_BRIDGE_HOME: home, SCAN_VIEWER_FILE: key, SCAN_BRIDGE_ORIGIN: origin,
    SCAN_MCP_URL: 'http://127.0.0.1:1/api/mcp', SCAN_PLACE: place }
  await assert.rejects(run(process.execPath, [cli], { env, timeout: 8000 }), /private key file/)
  await symlink(key, state)
  assert.throws(() => files.sessions.load(), /Unexpected session file/)
  await rm(state)
  files.sessions.save({})
  await chmod(state, 0o644)
  assert.throws(() => files.sessions.load(), /Unexpected session file/)
  await writeFile(join(home, 'control.sock'), 'unrelated')
  assert.throws(() => files.listen(() => ''), /Unexpected control socket/)
  assert.equal(await readFile(join(home, 'control.sock'), 'utf8'), 'unrelated')
})

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

type Reply = { status: number, headers: IncomingHttpHeaders, body: string }

test('bridge CLI approves privately, serves direct MCP calls, preserves sessions and persists revocation', unix, async t => {
  const home = await directory(t)
  const key = join(home, 'viewer')
  const state = join(home, 'sessions.json')
  await writeFile(key, viewer, { mode: 0o600 })
  let reads = 0
  const scan = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url !== '/api/mcp' || req.headers.authorization !== 'Bearer ' + viewer ||
        JSON.parse(body).params?.arguments?.place !== place) {
      res.writeHead(403).end()
      return
    }
    reads++
    const structuredContent = { place, areas: [{ objects: [{ label: 'lamp', privateNote: viewer }] }] }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent } }))
  })
  t.after(() => { scan.close(); scan.closeAllConnections() })
  const upstream = await listen(scan)
  const reserve = createServer()
  const port = await listen(reserve)
  await reserve[Symbol.asyncDispose]()
  const env = {
    SCAN_BRIDGE_HOME: home, SCAN_VIEWER_FILE: key, SCAN_BRIDGE_ORIGIN: origin, SCAN_BRIDGE_PORT: String(port),
    SCAN_MCP_URL: 'http://127.0.0.1:' + upstream + '/api/mcp', SCAN_PLACE: place,
  }

  let logs = ''
  async function start() {
    const child = spawn(process.execPath, [cli], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const closed = once(child, 'close')
    const ready = once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) })
    child.stdout.on('data', chunk => { logs += chunk })
    child.stderr.on('data', chunk => { logs += chunk })
    async function stop() {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), 3000)
      try { assert.equal((await closed)[0], 0) } finally { clearTimeout(force) }
    }
    t.after(stop)
    await Promise.race([ready, closed.then(() => assert.fail('Bridge exited before readiness'))])
    assert.match(logs, /on loopback port/)
    return stop
  }
  async function control(...args: string[]) {
    const result = await run(process.execPath, [cli, ...args], { env: { SCAN_BRIDGE_HOME: home }, timeout: 8000 })
    return result.stdout.trim()
  }
  function http(path: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<Reply>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', agent: false,
        headers: { host, ...headers }, signal: AbortSignal.timeout(5000),
      }, res => {
        let text = ''
        res.on('data', chunk => { text += chunk })
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  function post(path: string, form: Record<string, string>, headers: Record<string, string> = {}) {
    return http(path, new URLSearchParams(form).toString(), { 'content-type': 'application/x-www-form-urlencoded', ...headers })
  }
  function inventory(token: string) {
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'service-check', version: '1' },
    }
    const params = { _meta, name: 'inventory', arguments: {} }
    return http('/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }), {
      authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': version, 'mcp-method': 'tools/call', 'mcp-name': 'inventory',
    })
  }
  async function authorize() {
    // Public PKCE test vector from RFC 7636, Appendix B.
    const params = new URLSearchParams({
      ...client, redirect_uri: CHATGPT_CALLBACK, response_type: 'code', state: 'service-test', scope: 'scan.inventory',
      code_challenge_method: 'S256', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    })
    const page = await http('/authorize?' + params)
    assert.equal(page.status, 200)
    const cookie = page.headers['set-cookie']![0]!.split(';')[0]!
    const ticket = /name="ticket" value="([^"]+)"/.exec(page.body)![1]!
    const id = /<code>([A-F0-9]{12})<\/code>/.exec(page.body)![1]!
    const decide = () => post('/decision', { choice: 'allow', ticket }, { origin, cookie })
    assert.equal((await decide()).status, 403)
    assert.equal(await control('pending'), id)
    assert.match(await control('approve', id), /^Approved/)
    const redirect = await decide()
    assert.equal(redirect.status, 303)
    const code = new URL(redirect.headers.location!).searchParams.get('code')!
    const exchange = await post('/token', {
      ...client, grant_type: 'authorization_code', redirect_uri: CHATGPT_CALLBACK, code,
      code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    })
    assert.equal(exchange.status, 200)
    const pair = JSON.parse(exchange.body) as { access_token: string, refresh_token: string }
    const snapshot = await readFile(state, 'utf8')
    for (const secret of [viewer, id, ticket, code, pair.access_token, pair.refresh_token]) {
      assert.ok(secret && !snapshot.includes(secret) && !logs.includes(secret))
    }
    return pair
  }

  let stop = await start()
  assert.equal((await http('/mcp', undefined, { host: 'other.example' })).status, 421)
  assert.equal((await http('/pending')).status, 404)
  const socket = await lstat(join(home, 'control.sock'))
  assert.ok(socket.isSocket() && socket.uid === process.getuid!())
  assert.equal((await lstat(home)).mode & 0o077, 0)
  const a = await authorize()
  const b = await authorize()
  assert.equal((await lstat(state)).mode & 0o777, 0o600)
  assert.equal(await control('pending'), 'No pending requests.')
  await stop()

  stop = await start()
  const reply = await inventory(a.access_token)
  assert.equal(reply.status, 200)
  assert.deepEqual(JSON.parse(reply.body).result.structuredContent, { types: ['lamp'], partial: false })
  assert.ok(!reply.body.includes(viewer))
  assert.equal((await post('/revoke', { ...client, token: a.refresh_token })).status, 200)
  await stop()

  stop = await start()
  assert.equal((await inventory(a.access_token)).status, 401)
  assert.equal((await inventory(b.access_token)).status, 200)
  assert.match(await control('clear'), /^Cleared/)
  await stop()

  await start()
  assert.equal((await inventory(b.access_token)).status, 401)
  const refresh = await post('/token', { ...client, grant_type: 'refresh_token', refresh_token: b.refresh_token })
  assert.equal(refresh.status, 400)
  assert.equal(reads, 6) // One grant check per launch, plus exactly two authorized tool reads.
})
