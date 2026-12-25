/**
 * When the editor stops asking for its event stream (/events) again (src/viewer/event-stream-retry.ts): a page the server
 * refuses on every try, at its plain http address or a link's with no session, stops after two refusals in a row, and the
 * http page says why. A server that is away is asked again every time.
 *
 * Run: node --no-warnings --test tests/unit/node/event_stream_retry.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterStreamClosed, LIVE_NEEDS_HTTPS, REFUSED_IN_A_ROW, type StreamClosed, type StreamPage } from '../../../src/viewer/event-stream-retry.ts'

const REFUSED: StreamClosed = { opened: false, answers: true }
const AWAY: StreamClosed = { opened: false, answers: false }
const DROPPED: StreamClosed = { opened: true, answers: true }

const HTTP_PAGE: StreamPage = { linkToken: false, scansRefused: false, plainHttp: true }
const HTTPS_PAGE: StreamPage = { linkToken: false, scansRefused: false, plainHttp: false }
const LINK_NO_SESSION: StreamPage = { linkToken: true, scansRefused: false, plainHttp: false }

/** What the page does after each close in turn. */
function run(page: StreamPage, closes: StreamClosed[]): string[] {
  let refused = 0
  return closes.map((closed) => {
    const next = afterStreamClosed(refused, closed, page)
    refused = next.refused
    return next.then
  })
}

test('a page at the server\'s http address stops after two refusals in a row and says why', () => {
  assert.equal(REFUSED_IN_A_ROW, 2)
  assert.deepEqual(run(HTTP_PAGE, [REFUSED, REFUSED]), ['again', 'stop-say-https'])
  assert.match(LIVE_NEEDS_HTTPS, /won't update by itself/)
  assert.match(LIVE_NEEDS_HTTPS, /https:\/\/ address \(port 8443 in the Docker image\)/)
})

test('a link\'s page with no session stops after two refusals, with a scan to read or none', () => {
  assert.deepEqual(run(LINK_NO_SESSION, [REFUSED, REFUSED]), ['again', 'stop'])
  // As before: once /scans has refused it, it stops at the first close.
  assert.deepEqual(run({ ...LINK_NO_SESSION, scansRefused: true }, [REFUSED]), ['stop'])
})

test('a server that is away is asked again every time, and a refusal then counts from one', () => {
  assert.deepEqual(run(HTTP_PAGE, [AWAY, AWAY, AWAY, REFUSED, AWAY, REFUSED]), ['again', 'again', 'again', 'again', 'again', 'again'])
  assert.deepEqual(run(LINK_NO_SESSION, [AWAY, REFUSED, AWAY, REFUSED, REFUSED]), ['again', 'again', 'again', 'again', 'stop'])
})

test('a stream that opened and closed, as when the server restarts, starts the count over', () => {
  assert.deepEqual(run(HTTP_PAGE, [REFUSED, DROPPED, REFUSED, DROPPED]), ['again', 'again', 'again', 'again'])
})

test('any other page is asked again as before, refused or not', () => {
  assert.deepEqual(run(HTTPS_PAGE, [REFUSED, REFUSED, REFUSED, AWAY, DROPPED]), ['again', 'again', 'again', 'again', 'again'])
})

test('viewer.ts asks /health before it decides, and shows the strip the http page says it on', () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const start = viewer.indexOf('\nasync function connectServerEvents(')
  assert.notEqual(start, -1)
  const events = viewer.slice(start, viewer.indexOf('\n}\n', start))
  assert.match(events, /afterStreamClosed\(eventsRefused, \{ opened, answers: await askServer\(\) \}, page\)/)
  // The Windows desktop app is at http://tauri.localhost: told to open the server's https:// address, it has none to open.
  // Its dev window at http://localhost:5199 is refused for its address, so it still stops.
  assert.match(events, /const windowsApp = isNativeShell\(\) && location\.origin === 'http:\/\/tauri\.localhost'/)
  assert.match(events, /plainHttp: location\.protocol === 'http:' && !windowsApp \}/)
  assert.match(events, /if \(next\.then === 'stop-say-https'\) strips\.noLiveUpdates\(LIVE_NEEDS_HTTPS\)/)
  assert.match(events, /if \(next\.then === 'again'\) setTimeout\(\(\) => void connectServerEvents\(\), 3000\)/)
  const html = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  assert.match(html, /<div id="strip-live" class="ed-strip" role="status" hidden>.*<span id="strip-live-say"><\/span><button type="button" id="strip-live-ok"/)
})
