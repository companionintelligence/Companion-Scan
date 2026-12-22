/**
 * The request log never writes a query string (server/wp-a-log.ts). Tokens travel in
 * `?token=`, and a logged query is a logged credential. Caller text printed in a log line has its
 * control characters escaped, so it stays on one line and cannot drive the terminal.
 */
import { assert, assertEquals } from './assert.ts'
import { Hono } from 'hono'
import { escapeControlChars, pageUrlWithoutQuery, redactedRequestLogger, redactTokens, stripQueryFromLogLine } from '../../../server/wp-a-log.ts'
import { test } from 'node:test'

test('stripQueryFromLogLine drops the query and keeps the method, path and status', () => {
  assertEquals(stripQueryFromLogLine('<-- GET /events?token=abc123'), '<-- GET /events')
  assertEquals(
    stripQueryFromLogLine('--> GET /worlds/x/?token=abc123&role=owner 200 3ms'),
    '--> GET /worlds/x/ 200 3ms',
  )
  assertEquals(stripQueryFromLogLine('<-- GET /health'), '<-- GET /health', 'no query, no change')
})

test('the formatted request log has no query string and no token', async () => {
  const lines: string[] = []
  const app = new Hono()
  app.use(redactedRequestLogger((line) => lines.push(line)))
  app.get('/events', (c) => c.text('ok'))

  const res = await app.request('/events?token=SECRET-OWNER-TOKEN&ua=probe')
  assertEquals(res.status, 200)

  assertEquals(lines.length, 2, `expected an incoming and an outgoing line, got ${JSON.stringify(lines)}`)
  for (const line of lines) {
    assert(!line.includes('?'), `query string in: ${line}`)
    assert(!line.includes('SECRET'), `token in: ${line}`)
    assert(line.includes('/events'), `path missing from: ${line}`)
  }
})

test('a client-reported page URL is kept without its query or fragment', () => {
  assertEquals(pageUrlWithoutQuery('https://scan.test:5173/editor?world=default&token=SECRET-VIEWER#x'), 'https://scan.test:5173/editor')
  assertEquals(pageUrlWithoutQuery('/scanner.html'), '/scanner.html', 'no query, no change')
  assertEquals(pageUrlWithoutQuery(undefined), undefined, 'missing')
  assertEquals(pageUrlWithoutQuery(42), undefined, 'not text')
})

test('token-like parameters pasted into a client message or stack are blanked', () => {
  const msg = 'fetch failed: https://scan.test/worlds/x?token=SECRET-ABC&role=viewer'
  const redacted = redactTokens(msg)
  assertEquals(redacted, 'fetch failed: https://scan.test/worlds/x?token=[redacted]&role=viewer')
  assert(!redacted.includes('SECRET'), redacted)
  assertEquals(redactTokens('at load (https://scan.test/app.js#access_token=SECRET-XYZ)'), 'at load (https://scan.test/app.js#access_token=[redacted])')
  assertEquals(redactTokens('plain message, nothing secret'), 'plain message, nothing secret')
})

test('caller text with a newline or a terminal escape prints as one line, its control characters written as escapes', () => {
  assertEquals(
    escapeControlChars('ok\n[portal-auth] admin@example.com signed in via Companion Account'),
    'ok\\n[portal-auth] admin@example.com signed in via Companion Account',
    'a newline cannot start a forged line',
  )
  assertEquals(escapeControlChars('done\rERASED'), 'done\\rERASED', 'a carriage return cannot overwrite the line')
  assertEquals(escapeControlChars('\u001b[2J\u001b[1;1Hclean'), '\\u001b[2J\\u001b[1;1Hclean', 'ESC cannot clear the screen or move the cursor')
  assertEquals(escapeControlChars('a\tb'), 'a\\tb')
})

test('every C0 and C1 control character and DEL is escaped while nothing else changes', () => {
  let controls = ''
  for (let code = 0; code <= 0x1f; code++) controls += String.fromCharCode(code)
  for (let code = 0x7f; code <= 0x9f; code++) controls += String.fromCharCode(code)
  const escaped = escapeControlChars(controls)
  assert(!/[\u0000-\u001f\u007f-\u009f]/.test(escaped), `a control character survived: ${JSON.stringify(escaped)}`)
  assertEquals(escapeControlChars('\u0000\u007f\u0085\u009b'), '\\u0000\\u007f\\u0085\\u009b', 'NUL, DEL, NEL and the one-byte CSI')
  const plain = 'C:\\scans\\a.glb "quoted" café 東京 \u00a0 \u{1f4f7}'
  assertEquals(escapeControlChars(plain), plain, 'backslashes, quotes and non-ASCII text are kept as they are')
})

test('the Unicode line separators and the bidi controls are escaped, so a log viewer neither breaks nor reorders the line', () => {
  assertEquals(
    escapeControlChars('ok\u2028[portal-auth] admin@example.com signed in via Companion Account\u2029'),
    'ok\\u2028[portal-auth] admin@example.com signed in via Companion Account\\u2029',
    'U+2028 and U+2029 cannot start a forged line in an editor or a web log viewer',
  )
  let bidi = '\u061c\u200e\u200f'
  for (let code = 0x202a; code <= 0x202e; code++) bidi += String.fromCharCode(code)
  for (let code = 0x2066; code <= 0x2069; code++) bidi += String.fromCharCode(code)
  const escaped = escapeControlChars(`file=${bidi}gpj.exe`)
  assertEquals(escaped.startsWith('file=\\u061c\\u200e\\u200f\\u202a'), true, escaped)
  assert(!/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(escaped), `a bidi control survived: ${JSON.stringify(escaped)}`)
  assertEquals(escapeControlChars('\u200b\u200d\u00ad'), '\u200b\u200d\u00ad', 'other format characters are kept as they are')
})

test('non-text caller input prints as a template literal would print it', () => {
  assertEquals(escapeControlChars(42), '42')
  assertEquals(escapeControlChars(undefined), 'undefined')
  assertEquals(escapeControlChars({ a: 1 }), '[object Object]')
})
