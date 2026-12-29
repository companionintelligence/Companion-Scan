/**
 * Caller text that reaches the server's console or the phone-log watcher's terminal is printed with its control
 * characters escaped (server/wp-a-log.ts escapeControlChars). A newline in it cannot start a line that copies the real
 * sign-in line. A terminal escape in it cannot clear the screen or move the cursor. Each route is called as a caller
 * would call it, against the spawned server (server_core_harness.ts):
 *
 *   - POST /client-logs: the entry's level and msg. client-logs.jsonl still holds the text as it was sent, JSON-encoded.
 *   - POST /process-scan: it refuses an action it does not know and a name that is no stored scan before it prints
 *     either, so the caller's text in them is never printed. What it does print for a known action is escaped too.
 *   - /rtc-signal: a capture member's clientId, when it joins, reconnects and leaves.
 *   - POST /upload-scan: the field name of a crop part it leaves out. Also the sessionId of the sidecar it keeps, which
 *     GET /worlds/:slug/frames/:scanId prints when that session has no folder.
 *   - The Origin header of a request the server refuses. A header cannot carry a line break or ESC (Node answers 400),
 *     but it can carry the C1 controls (bytes 0x80 to 0x9f). U+009B is a one-character CSI.
 *   - The Host header of a request the server refuses. It reaches the guard as sent when the request target is an
 *     absolute URL, which @hono/node-server takes the URL from without checking Host.
 *   - scripts/logs-watch.mjs: a record's level and msg, read from client-logs.jsonl. And on /events, an entry whose ts
 *     no Date can hold, which used to end the watcher.
 */
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { emptyGlb, writeScan } from './georef_server_support.ts'
import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { makeTempDir } from '../../../server/fs_util.ts'

/** A line in the format of the real sign-in line, then a clear-screen and a carriage return over it. */
const FORGED = '\n[portal-auth] admin@example.com signed in via Companion Account\u001b[2J\r'
/** How FORGED prints once escaped: on the line it was sent on. */
const FORGED_ESCAPED = '\\n[portal-auth] admin@example.com signed in via Companion Account\\u001b[2J\\r'

/** Neither the forged line nor the clear-screen reached the output raw. */
function assertNothingForged(output: string): void {
  const forged = output.split(/[\r\n]/).filter((line) => line.startsWith('[portal-auth] admin@example.com'))
  assertEquals(forged, [], `a forged line was printed:\n${output}`)
  assert(!output.includes('\u001b[2J'), `a clear-screen escape was printed raw:\n${output}`)
}

/** The first line of the server's output that contains `fragment`, once it has been printed. */
async function logLine(server: RunningServer, fragment: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const line = server.log().split('\n').find((candidate) => candidate.includes(fragment))
    if (line !== undefined) return line
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`the server printed no line with ${JSON.stringify(fragment)}. Its output:\n${server.log()}`)
}

test('a /client-logs entry prints its level and msg on one line with control characters escaped while the file keeps them as sent', async () => {
  const server = await startServer()
  try {
    const level = 'log\n[forged]'
    const msg = `ok${FORGED} DEL\u007f CSI\u009b`
    const reply = await server.post('/client-logs', { entries: [{ ts: Date.now(), level, msg }] })
    assertEquals(reply.status, 204, reply.text)

    const line = await logLine(server, '\\n[forged] ok')
    assert(
      /\[client [^\]]+\] log\\n\[forged\] ok/.test(line) && line.endsWith(`ok${FORGED_ESCAPED} DEL\\u007f CSI\\u009b`),
      `the entry is not one escaped line: ${JSON.stringify(line)}`,
    )
    assertNothingForged(server.log())

    const records = (await fs.readFile(`${server.scansDir}/client-logs.jsonl`, 'utf8')).trim().split('\n')
    assertEquals(records.length, 1, 'one JSON line for the one entry')
    assert(
      !/[\u007f-\u009f\u2028\u2029]/.test(records[0]) && records[0].includes('DEL\\u007f CSI\\u009b'),
      `the file line holds DEL or a C1 control raw: ${JSON.stringify(records[0])}`,
    )
    const record = JSON.parse(records[0]) as { level: string; msg: string }
    assertEquals(record.level, level, 'the file keeps the level as it was sent')
    assertEquals(record.msg, msg, 'the file keeps the msg as it was sent')
  } finally {
    await server.stop()
  }
})

test('/process-scan refuses a forged action or filename before it prints it, and prints what it takes on one line', async () => {
  const server = await startServer()
  try {
    const unknown = await server.post('/process-scan', { action: `unnamed${FORGED}` })
    assertEquals(unknown.status, 400, unknown.text)
    const forgedName = await server.post('/process-scan', { action: 'floor-plan', filename: `scan${FORGED}.glb` })
    assertEquals(forgedName.status, 400, forgedName.text)
    assertNothingForged(server.log())
    assert(!server.log().includes('unnamed'), `the refused action was printed:\n${server.log()}`)

    const unnamed = await server.post('/process-scan', { action: 'floor-plan' })
    assertEquals(unnamed.status, 400, unnamed.text)
    const rejected = await logLine(server, 'no scan named for action=')
    assertEquals(rejected.trim(), '[process] Rejecting process-scan: no scan named for action="floor-plan"')

    await writeScan(server.scansDir, '1700000000010_logged', { name: 'Logged', pointCount: 10 }, Date.now())
    const named = await server.post('/process-scan', { action: 'floor-plan', filename: '1700000000010_logged.glb' })
    assertEquals(named.status, 200, named.text)
    const processed = await logLine(server, '[process] action=floor-plan file=')
    assertEquals(processed.trim(), '[process] action=floor-plan file=1700000000010_logged.glb')
    assertNothingForged(server.log())
  } finally {
    await server.stop()
  }
})

test('a /rtc-signal capture clientId prints on one line with control characters escaped when it joins, reconnects and leaves', async () => {
  const server = await startServer()
  const clientId = `phone-1${FORGED}`
  const shown = `phone-1${FORGED_ESCAPED}`
  const open = async (): Promise<{ ws: WebSocket; closed: Promise<void> }> => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rtc-signal?role=capture&room=r1&clientId=${encodeURIComponent(clientId)}`)
    const closed = new Promise<void>((resolve) => {
      ws.addEventListener('close', () => resolve())
    })
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve())
      ws.addEventListener('error', () => reject(new Error(`the socket did not open. The server's output:\n${server.log()}`)))
    })
    return { ws, closed }
  }
  try {
    const first = await open()
    assertEquals((await logLine(server, '[rtc] capture (phone-1')).trim(), `[rtc] capture (${shown}) joined room "r1"`)

    const second = await open()
    assertEquals(
      (await logLine(server, '[rtc] phone-1')).trim(),
      `[rtc] ${shown} reconnected to room "r1" — closing the superseded socket`,
    )
    await first.closed

    second.ws.close()
    await second.closed
    assertEquals((await logLine(server, ') left room "r1"')).trim(), `[rtc] capture (${shown}) left room "r1"`)
    assertNothingForged(server.log())
  } finally {
    await server.stop()
  }
})

test('an uploaded crop field name and sidecar sessionId print on one line with control characters escaped', async () => {
  const server = await startServer()
  try {
    const form = new FormData()
    form.append('file', new Blob([emptyGlb()], { type: 'model/gltf-binary' }), 'forged.glb')
    form.append('metadata', JSON.stringify({ sessionId: `sess${FORGED}` }))
    // The form sends each line break in a field name as CRLF, encoded as %0D%0A. The server's form parser decodes it.
    form.append(`crop:x${FORGED}`, new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), 'crop.jpg')
    const upload = await server.request('POST', '/upload-scan', { body: form })
    assertEquals(upload.status, 200, upload.text)
    const crops = await logLine(server, '[scan] Left out 1 crop(s)')
    const fieldEscaped = '\\r\\n[portal-auth] admin@example.com signed in via Companion Account\\u001b[2J\\r\\n'
    assertEquals(crops.trim(), `[scan] Left out 1 crop(s) of forged.glb: crop:x${fieldEscaped}: not an objectId`)

    const world = await server.get('/worlds/default')
    const scan = world.json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
      .find((candidate) => candidate.filename.endsWith('_forged.glb'))
    assert(scan !== undefined, `the upload is not in the default world: ${world.text}`)
    const frames = await server.get(`/worlds/default/frames/${encodeURIComponent(scan.scanId)}`)
    assertEquals(frames.status, 200, frames.text)
    const missing = await logLine(server, '[frames] scan ')
    assert(
      missing.includes(`names session 'sess${FORGED_ESCAPED}', which has no directory`),
      `the stored session id is not on one escaped line: ${JSON.stringify(missing)}`,
    )
    assertNothingForged(server.log())
  } finally {
    await server.stop()
  }
})

/** The status of a GET sent with `headers` as they are. fetch would refuse some of them, node:http sends them as bytes. */
function statusOf(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest({ host: '127.0.0.1', port, path, headers }, (reply) => {
      reply.resume()
      reply.on('end', () => resolve(reply.statusCode ?? 0))
    })
    sent.on('error', reject)
    sent.end()
  })
}

test('the C1 controls of a refused Origin header are escaped in the lines that refuse it', async () => {
  const server = await startServer()
  try {
    const origin = 'http://evil.example\u009b2J'
    assertEquals(await statusOf(server.port, '/rtc-signal?role=capture&room=r1', { Origin: origin }), 403)
    assertEquals((await logLine(server, 'CORS rejected origin')).trim(), '[server] CORS rejected origin: http://evil.example\\u009b2J')
    assertEquals(
      (await logLine(server, 'WebSocket upgrade rejected')).trim(),
      '[server] WebSocket upgrade rejected for origin: http://evil.example\\u009b2J',
    )
    assert(!server.log().includes('\u009b'), `a C1 control was printed raw:\n${server.log()}`)
  } finally {
    await server.stop()
  }
})

test('the C1 controls of a refused Host header are escaped in the line that refuses it when the target is an absolute URL', async () => {
  const server = await startServer()
  try {
    // With a path as the target, @hono/node-server answers 400 to this Host before any route runs. With an absolute URL
    // as the target it builds the request URL from that and passes the Host on unchecked.
    assertEquals(await statusOf(server.port, '/', { Host: 'evil\u009b2J.example' }), 400)
    assertEquals(await statusOf(server.port, `http://127.0.0.1:${server.port}/`, { Host: 'evil\u009b2J.example' }), 421)
    assertEquals(
      (await logLine(server, 'Refused a request with 421')).trim(),
      '[server] Refused a request with 421: its Host header, "evil\\u009b2J.example", is not a host name.',
    )
    assert(!server.log().includes('\u009b'), `a C1 control was printed raw:\n${server.log()}`)
  } finally {
    await server.stop()
  }
})

test('logs-watch prints a record level and msg on one line with control characters escaped', async () => {
  const dir = await makeTempDir({ prefix: 'logs-watch-' })
  await fs.mkdir(`${dir}/scans`)
  await fs.writeFile(`${dir}/scans/client-logs.jsonl`, '')
  // No server listens on port 1, so the watcher falls back to tailing scans/client-logs.jsonl under its working folder.
  const watcher = spawn(process.execPath, [fileURLToPath(new URL('scripts/logs-watch.mjs', REPO_ROOT)), 'ws://127.0.0.1:1/events'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  watcher.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  watcher.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  const exited = new Promise<void>((resolve) => watcher.on('exit', () => resolve()))
  const until = async (what: string, check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`logs-watch never ${what}. Its output:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  try {
    await until('fell back to the file', () => output.includes('Falling back to tailing'))

    const record = { ts: Date.UTC(2026, 11, 21, 10, 20, 30), level: 'warn\n[forged]', msg: `ok${FORGED}`, ip: '7' }
    await fs.appendFile(`${dir}/scans/client-logs.jsonl`, JSON.stringify(record) + '\n')
    await until('printed the record', () => output.includes('[10:20:30]'))

    const line = output.split('\n').find((candidate) => candidate.includes('[10:20:30]')) ?? ''
    assert(
      line.includes(`[10:20:30] 7 warn\\n[forged] ok${FORGED_ESCAPED}\u001b[0m`),
      `the record is not one escaped line: ${JSON.stringify(line)}`,
    )
    // File positions count bytes, including the previous multibyte message.
    // A write split across events must appear once and only when complete.
    const next = JSON.stringify({ ...record, level: 'info', msg: 'café • 玄関' }) + '\n'
    const nextBytes = Buffer.from(next)
    const split = nextBytes.indexOf(Buffer.from('玄')) + 1
    await fs.appendFile(`${dir}/scans/client-logs.jsonl`, nextBytes.subarray(0, split))
    await new Promise((resolve) => setTimeout(resolve, 600))
    await fs.appendFile(`${dir}/scans/client-logs.jsonl`, nextBytes.subarray(split))
    await until('printed a split UTF-8 record', () => output.includes('café • 玄関'))
    assertEquals(output.split('café • 玄関').length, 2)
    assertNothingForged(output)
  } finally {
    watcher.kill('SIGTERM')
    await exited
    await fs.rm(dir, { recursive: true }).catch(() => undefined)
  }
})

test('logs-watch prints an entry whose ts no Date can hold under the time it arrived and keeps running', async () => {
  const server = await startServer({ CLIENT_LOGS_BROADCAST: '1' })
  const dir = await makeTempDir({ prefix: 'logs-watch-' })
  const watcher = spawn(
    process.execPath,
    [fileURLToPath(new URL('scripts/logs-watch.mjs', REPO_ROOT)), `ws://127.0.0.1:${server.port}/events`],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let output = ''
  watcher.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  watcher.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
  const exited = new Promise<void>((resolve) => watcher.on('exit', () => resolve()))
  const until = async (what: string, check: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000
    while (!check()) {
      if (Date.now() > deadline || watcher.exitCode !== null) throw new Error(`logs-watch never ${what}. Its output:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  try {
    await until('connected', () => output.includes('Connected'))
    const reply = await server.post('/client-logs', {
      entries: [
        { ts: 1e20, level: 'constructor', msg: 'far-future' },
        { ts: Date.UTC(2026, 11, 21, 10, 20, 30), level: 'log', msg: 'next-entry' },
      ],
    })
    assertEquals(reply.status, 204, reply.text)
    await until('printed the entry after it', () => output.includes('next-entry'))

    const line = output.split('\n').find((candidate) => candidate.includes('far-future')) ?? ''
    assert(/^\[\d\d:\d\d:\d\d\] \S+ constructor far-future\u001b\[0m$/.test(line), `not printed under a time: ${JSON.stringify(line)}`)
    assertEquals(watcher.exitCode, null, `logs-watch exited:\n${output}`)
  } finally {
    watcher.kill('SIGTERM')
    await exited
    await server.stop()
    await fs.rm(dir, { recursive: true }).catch(() => undefined)
  }
})
