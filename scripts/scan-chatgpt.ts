/**
 * Run with Node 26+. See docs/operations/CHATGPT_BRIDGE.md.
 * Host only this process behind the dedicated TLS endpoint. Never expose the Scan listener.
 */
import { createServer } from 'node:http'
import { constants, open } from 'node:fs/promises'
import { loadEvidence } from '../server/agent_mcp/scan_evidence.ts'
import { serviceFiles } from '../server/agent_mcp/bridge_service.ts'
import { createInterface } from 'node:readline'
import { createChatBridge, readInventory } from '../server/agent_mcp/chatgpt_bridge.ts'

const home = process.env['SCAN_BRIDGE_HOME']
const service = home ? serviceFiles(home) : undefined
if (process.argv.length > 2) {
  const command = process.argv.slice(2).join(' ')
  if (!service || !/^(?:pending|clear|approve [A-F0-9]{12})$/.test(command))
    throw new Error('Use pending, approve ID or clear with SCAN_BRIDGE_HOME')
  await new Promise<void>((resolve) => service.command(command).once('close', () => resolve()))
  process.exit(process.exitCode ?? 0)
}
function setting(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing setting ' + name)
  return value
}
async function grant() {
  const fd = await open(
    setting('SCAN_VIEWER_FILE'),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK,
  )
  try {
    const info = await fd.stat()
    if (
      !info.isFile() ||
      info.size > 128 ||
      (process.platform !== 'win32' && (info.mode & 0o077 || info.uid !== process.getuid?.()))
    ) {
      throw new Error('Use a private key file owned by this process user, mode 0600.')
    }
    return (await fd.readFile('utf8')).trim()
  } finally {
    await fd.close()
  }
}

const origin = setting('SCAN_BRIDGE_ORIGIN')
const port = Number(process.env['SCAN_BRIDGE_PORT'] ?? 18876)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port')
const file = process.env['SCAN_BRIDGE_EVIDENCE_FILE']
if (file && ['SCAN_VIEWER_FILE', 'SCAN_PLACE', 'SCAN_MCP_URL'].some((k) => process.env[k]))
  throw Error('Use an isolated evidence bridge without upstream settings.')
const config = {
  origin,
  sessions: service?.sessions,
  ...(file
    ? { evidence: await loadEvidence(file) }
    : { upstream: setting('SCAN_MCP_URL'), place: setting('SCAN_PLACE'), viewer: await grant() }),
  onApproval(match: string) {
    if (!service) console.log('New ChatGPT request. Only if your browser shows the same ID, type approve ' + match)
  },
  onInventory() {
    console.log(new Date().toISOString(), 'Inventory read succeeded.')
  },
}
const bridge = createChatBridge(config)
try {
  if (!('evidence' in config)) await readInventory(config)
} catch {
  throw new Error('Cannot read the configured place. Check Scan, MCP and the facts grant.')
}
// Bound public work without storing client addresses. Keep sign-in and inventory budgets separate.
const counters = new Map<string, { until: number; count: number }>()
function allowed(path: string) {
  const bucket = path === '/mcp' ? 'mcp' : path === '/authorize' ? 'consent' : 'other'
  const now = Date.now()
  const counter = counters.get(bucket)
  if (!counter || counter.until <= now) {
    counters.set(bucket, { until: now + 10_000, count: 1 })
    return true
  }
  return ++counter.count <= (bucket === 'consent' ? 10 : 180)
}
const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.headers.host !== new URL(origin).host) {
      res.writeHead(421).end()
      return
    }
    if (!allowed(new URL(origin + req.url).pathname)) {
      res.writeHead(429, { 'Retry-After': '10' }).end()
      return
    }
    const headers = new Headers()
    for (const name of [
      'content-type',
      'accept',
      'authorization',
      'cookie',
      'origin',
      'mcp-protocol-version',
      'mcp-method',
      'mcp-name',
    ]) {
      const value = req.headers[name]
      if (typeof value === 'string') headers.set(name, value)
    }
    const body: Buffer[] = []
    let size = 0
    for await (const data of req) {
      size += data.length
      if (size > 65_536) {
        res.writeHead(413).end()
        return
      }
      body.push(data)
    }
    const request = new Request(origin + req.url, {
      method: req.method,
      headers,
      ...(size ? { body: Buffer.concat(body) } : {}),
    })
    const answer = await bridge.handle(request)
    const path = new URL(request.url).pathname
    if (
      [
        '/mcp',
        '/authorize',
        '/token',
        '/revoke',
        '/decision',
        '/.well-known/oauth-protected-resource/mcp',
        '/.well-known/oauth-authorization-server',
      ].includes(path)
    ) {
      const protocol = headers.get('mcp-protocol-version') ?? ''
      const method = headers.get('mcp-method') ?? ''
      const routing =
        path === '/mcp'
          ? [
              /^\d{4}-\d{2}-\d{2}$/.test(protocol) ? protocol : '-',
              ['server/discover', 'tools/list', 'tools/call', 'initialize', 'ping'].includes(method) ? method : '-',
            ]
          : []
      console.log(new Date().toISOString(), req.method, path, answer.status, ...routing)
    }
    res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
  } catch {
    if (!res.headersSent) res.writeHead(400)
    res.end()
  }
})
server.maxConnections = 64
function command(line: string): string {
  if (line === 'pending') return bridge.pending().join('\n') || 'No pending requests.'
  if (line === 'clear') {
    bridge.clear()
    return 'Cleared all authorizations.'
  }
  const match = /^approve ([A-F0-9]{12})$/.exec(line.trim())
  return match && bridge.approve(match[1]!) ? 'Approved. Continue in your browser.' : 'No matching request.'
}
const input = service ? undefined : createInterface({ input: process.stdin })
input?.on('line', (line) => console.log(command(line)))
let control: ReturnType<NonNullable<typeof service>['listen']> | undefined
const stop = () => {
  if (!service) bridge.clear()
  server.close()
  server.closeAllConnections()
  input?.close()
  control?.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
server.listen(port, '127.0.0.1', () => {
  control = service?.listen(command)
  console.log(
    file ? 'ChatGPT evidence bridge:' : 'ChatGPT inventory bridge:',
    origin + '/mcp',
    'for',
    'place' in config ? config.place : 'private export',
    'on loopback port',
    port,
  )
  console.log(
    service
      ? 'Use the private control socket to approve or clear sessions.'
      : 'Use OAuth. Type clear to revoke all sessions or stop this process to disconnect.',
  )
})
