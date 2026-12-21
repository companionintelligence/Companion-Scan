/**
 * Run with Node 26+. See docs/operations/CHATGPT_BRIDGE.md.
 * Host only this process behind the dedicated TLS endpoint. Never expose the Scan listener.
 */
import { createServer } from 'node:http'
import { constants, open } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { createChatBridge, readInventory } from '../server/agent_mcp/chatgpt_bridge.ts'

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
const config = {
  origin,
  upstream: setting('SCAN_MCP_URL'),
  place: setting('SCAN_PLACE'),
  viewer: await grant(),
  onApproval(match: string) {
    console.log('New ChatGPT request. Only if your browser shows the same ID, type approve ' + match)
  },
  onInventory() {
    console.log(new Date().toISOString(), 'Inventory read succeeded.')
  },
}
const bridge = createChatBridge(config)
try {
  await readInventory(config)
} catch {
  throw new Error('Cannot read the configured place. Check Scan, MCP and the facts grant.')
}
const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.headers.host !== new URL(origin).host) {
      res.writeHead(421).end()
      return
    }
    const headers = new Headers()
    for (const name of ['content-type', 'accept', 'authorization', 'cookie', 'origin', 'mcp-protocol-version']) {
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
      console.log(new Date().toISOString(), req.method, path, answer.status)
    }
    res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
  } catch {
    if (!res.headersSent) res.writeHead(400)
    res.end()
  }
})
server.maxConnections = 64
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  if (line === 'clear') {
    bridge.clear()
    console.log('Cleared all authorizations.')
    return
  }
  const match = /^approve ([A-F0-9]{12})$/.exec(line.trim())
  console.log(match && bridge.approve(match[1]!) ? 'Approved. Continue in your browser.' : 'No matching request.')
})
const stop = () => {
  bridge.clear()
  server.close()
  server.closeAllConnections()
  input.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
server.listen(port, '127.0.0.1', () => {
  console.log('ChatGPT inventory bridge:', origin + '/mcp', 'for', config.place, 'on loopback port', port)
  console.log('Use OAuth. Type clear to revoke all sessions or stop this process to disconnect.')
})
