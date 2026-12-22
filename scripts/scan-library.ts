/** Run next to Scan. Only expose the public port to the MCP client. See docs/operations/SCAN_LIBRARY.md. */
import { readFileSync, lstatSync } from 'node:fs'
import { parseAccountReviews } from '../server/agent_mcp/account_reviews.ts'
import { createServer } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { createChatBridge } from '../server/agent_mcp/chatgpt_bridge.ts'
import { createLibraryLogin } from '../server/agent_mcp/library_login.ts'

function setting(key: string) {
  const v = process.env[key]
  if (!v) throw Error('Missing ' + key)
  return v
}
function port(key: string) {
  const p = Number(setting(key))
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw Error('Invalid port ' + key)
  return p
}
const origin = setting('SCAN_LIBRARY_ORIGIN')
const scanOrigin = setting('SCAN_ACCOUNT_ORIGIN')
const scansDir = setting('SCANS_DIR')
const sessionsDir = process.env['SESSIONS_DIR'] || join(scansDir, 'sessions')
if (!isAbsolute(scansDir) || !isAbsolute(sessionsDir)) throw Error('Use absolute Scan data directories')
const publicPort = port('SCAN_LIBRARY_PORT')
const consentPort = port('SCAN_LIBRARY_CONSENT_PORT')
const scanPort = port('SCAN_LIBRARY_LOCAL_SCAN_PORT')
if (new Set([publicPort, consentPort, scanPort]).size !== 3) throw Error('Use three distinct ports')
function loadReviews(file?: string) {
  if (!file) return
  const stat = isAbsolute(file) && lstatSync(file)
  if (!stat || !stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024 || (stat.mode & 0o077) !== 0)
    throw Error('Use an owner-only review file outside the scan directory')
  try {
    return parseAccountReviews(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    throw Error('Invalid account review registry')
  }
}

const { account, handlePrivate } = createLibraryLogin({
  origin,
  scanOrigin,
  scansDir,
  sessionsDir,
  reviews: loadReviews(process.env['SCAN_LIBRARY_REVIEWS']),
  loopback: 'http://127.0.0.1:' + scanPort,
  enablePhotos: process.env['SCAN_LIBRARY_PHOTOS'] === '1',
})
const bridge = createChatBridge({ origin, account })

function listen(localPort: number, base: string, consent: boolean) {
  const counters = new Map<string, { n: number; until: number }>()
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    try {
      const raw = req.url ?? ''
      if (
        req.headers.host !== new URL(base).host ||
        !raw.startsWith('/') ||
        raw.startsWith('//') ||
        raw.includes('\\') ||
        !['GET', 'POST'].includes(req.method ?? '')
      ) {
        res.writeHead(400).end()
        return
      }
      // A path mount may strip its prefix. The consent listener never dispatches public calls.
      const url = new URL(base + raw)
      if (consent && url.pathname === '/') url.pathname = '/authenticate/scan-library/'
      const bucket = consent ? 'private' : url.pathname === '/authorize' ? 'start' : 'api'
      const now = Date.now()
      let count = counters.get(bucket)
      if (!count || count.until <= now) {
        count = { n: 0, until: now + 10000 }
        counters.set(bucket, count)
      }
      if (++count.n > (bucket === 'start' ? 12 : 180)) {
        res.writeHead(429).end()
        return
      }
      const headers = new Headers()
      for (const key of [
        'content-type',
        'accept',
        'authorization',
        'cookie',
        'origin',
        'mcp-protocol-version',
        'mcp-method',
        'mcp-name',
      ]) {
        const value = req.headers[key]
        if (typeof value === 'string') headers.set(key, value)
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > (consent ? 2048 : 65536)) {
          res.writeHead(413).end()
          return
        }
        chunks.push(part)
      }
      const request = new Request(url, {
        method: req.method,
        headers,
        ...(size ? { body: Buffer.concat(chunks) } : {}),
      })
      const answer = await (consent ? handlePrivate(request) : bridge.handle(request))
      const route = consent
        ? 'consent'
        : ['/authorize', '/token', '/mcp', '/revoke', '/connected'].includes(url.pathname)
          ? url.pathname
          : 'other'
      console.log(new Date().toISOString(), route, answer.status)
      res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
    } catch {
      if (!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  server.maxConnections = 48
  return server.listen(localPort, '127.0.0.1')
}
const listeners = [listen(publicPort, origin, false), listen(consentPort, scanOrigin, true)]
function stop() {
  bridge.clear()
  for (const server of listeners) {
    server.close()
    server.closeAllConnections()
  }
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
