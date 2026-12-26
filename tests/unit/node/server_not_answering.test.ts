/**
 * The toast when a photo gets no answer from the Scan server while the phone is online (src/ui/fp/walk-copy.ts,
 * `serverNotAnswering`, said by the capture path in src/main.ts). It names the server and names Tailscale only for a
 * tailnet address: a server on this computer or the local network needs no Tailscale.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/server_not_answering.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverNotAnswering, signInAfterWalk } from '../../../src/ui/fp/walk-copy.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const MAIN = readFileSync(join(root, 'src/main.ts'), 'utf8')

test('a tailnet server is named with the advice to check Tailscale', () => {
  assert.equal(serverNotAnswering('beta-red', 'https://beta-red.capybara-ulmer.ts.net:18443/'), "✕ Can't reach beta-red\n• Check Tailscale is on")
  assert.equal(serverNotAnswering('100.101.12.7', 'https://100.101.12.7:8443/'), "✕ Can't reach 100.101.12.7\n• Check Tailscale is on")
})

test('a proxy that answered for a tailnet server means Tailscale is on: the server is what to check', () => {
  const said = serverNotAnswering('beta-red', 'https://beta-red.capybara-ulmer.ts.net:18443/', true)
  assert.equal(said, "✕ Can't reach beta-red\n• Check that it's running")
})

test('any other server is named without Tailscale', () => {
  for (const [name, address] of [
    ['127.0.0.1', 'http://127.0.0.1:21270/'],
    ['192.168.1.20', 'https://192.168.1.20:8443/'],
    ['scan', 'https://scan.example.com/'],
    ['scan', 'not an address'],
  ]) {
    const said = serverNotAnswering(name!, address!)
    assert.equal(said, `✕ Can't reach ${name}\n• Check that it's running`, address)
    assert.doesNotMatch(said, /Tailscale/)
  }
})

test('a photo that a login in front of the server turned away says so, and so does the rest of the walk', () => {
  assert.equal(signInAfterWalk('beta-red'), '✕ beta-red asks you to sign in again\n• Finish the walk, then sign in')
  // Asked for a photo with no answer or an unread one alone. Every other failure keeps its own words.
  assert.match(MAIN, /const signIn = e instanceof InferServerError && \(e\.code === 'network' \|\| e\.code === 'http'\) && await loginAsks\(e\.status \?\? 0\)\n[^\n]*\n +if \(!report\(\)\) return\n +if \(signIn\) \{\n +overlay\.setStatus\(signInAfterWalk\(serverName\(apiBase\(\)\)\), 'sticky'\)/)
  assert.match(MAIN, /new SendingWatch\(\(\) => loginAsks\(0\)\)/)
  assert.match(MAIN, /notReaching: sending === 'not-sending' && \(sendingWatch\.signIn \? 'sign-in' : true\),/)
  assert.match(MAIN, /cameraFrames\.onStatus\(\{ \.\.\.s, signInNeeded: sendingWatch\.signIn \}\)/)
})

test('the walk says it for a photo with no answer while online and no longer blames Tailscale whatever the address', () => {
  assert.doesNotMatch(MAIN, /Server unreachable\\n• Check Tailscale is on/)
  assert.match(MAIN, /overlay\.setStatus\(navigator\.onLine \? serverNotAnswering\(serverName\(server\), server, e\.status !== undefined\) : '✕ You are offline\\n• Reconnect to continue', 'sticky'\)/)
  // Things says it is waiting for the server while the server can't be reached, offline or not answering.
  assert.match(MAIN, /offline: \(\) => sendingWatch\.away\(navigator\.onLine\),/)
  // The watch hears the phone's network with each status. It starts again for another server.
  assert.match(MAIN, /sendingWatch\.observe\(s, performance\.now\(\), navigator\.onLine\)/)
  assert.match(MAIN, /addEventListener\(SCAN_SERVER_CHANGE_EVENT, \(\) => sendingWatch\.serverChanged\(\)\)/)
  // No photo guide while the server gives no answer: a photo can't count toward it.
  assert.match(MAIN, /photos: !photosPaused && sending === 'sending' && !sendingWatch\.away\(navigator\.onLine\) \? photos : null,/)
})
