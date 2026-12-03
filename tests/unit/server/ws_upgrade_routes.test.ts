/**
 * /events and /rtc-signal on Node (ADR 0016): the upgrade runs through the routes' own checks first, as it did on Deno.
 *
 *   - A page from an origin the server does not admit is refused with 403, and no socket opens.
 *   - A client that sends no Origin (not a browser) and a page from an admitted origin are upgraded (101).
 *   - The preview roles of /rtc-signal (phone, viewer) answer 404 while VITE_ENABLE_WEBRTC_LIVE is off; capture is
 *     not gated.
 *   - With sign-in on, the session guard runs on the upgrade (A-03). A socket opens with a session in its Authorization
 *     header (the Unity app), or with a URL token minted for that socket's path (a phone or desktop app, whose
 *     WebSocket cannot send a header). A session in the URL opens nothing, nor does a token for a plain GET or for
 *     another path.
 *
 * A raw HTTP upgrade request, so the test sets the Origin header itself, against the spawned server
 * (server_core_harness.ts).
 */
import { assertEquals } from './assert.ts'
import { companionSession, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { request } from 'node:http'
import { test } from 'node:test'

/** The status the server answers a WebSocket upgrade of `path` with: 101 when it upgrades. */
function upgradeStatus(port: number, path: string, origin?: string, extra: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        ...(origin ? { Origin: origin } : {}),
        ...extra,
      },
    })
    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode ?? 0)
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

test('the WebSocket routes refuse a foreign origin with 403, gate the preview roles, and upgrade the rest', async () => {
  const server = await startServer()
  try {
    const foreign = 'https://elsewhere.example'
    const admitted = 'https://scan.test:5173' // the harness's TAILSCALE_HOSTNAME, on the Vite port
    assertEquals(await upgradeStatus(server.port, '/events', foreign), 403, '/events from a foreign page')
    assertEquals(await upgradeStatus(server.port, '/events'), 101, '/events from a client that sends no Origin')
    assertEquals(await upgradeStatus(server.port, '/events', admitted), 101, '/events from an admitted page')
    assertEquals(await upgradeStatus(server.port, '/rtc-signal?role=capture&room=r1&clientId=c1', foreign), 403, '/rtc-signal from a foreign page')
    assertEquals(await upgradeStatus(server.port, '/rtc-signal?role=viewer&room=r1'), 404, 'the preview pair is off')
    assertEquals(await upgradeStatus(server.port, '/rtc-signal?role=phone&room=r1'), 404, 'the preview pair is off')
    assertEquals(await upgradeStatus(server.port, '/rtc-signal?role=capture&room=r1&clientId=c1', admitted), 101, 'capture is not gated')
  } finally {
    await server.stop()
  }
})

test('with sign-in on, a socket opens with a session header or a URL token for it, and never with a session in its URL', async () => {
  const server = await startServer(SIGN_IN_ON)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const urlToken = async (path: string, use: 'get' | 'socket'): Promise<string> => {
      const reply = await server.post('/authenticate/url-token', { path, use }, { bearer: session })
      assertEquals(reply.status, 200, why(`a URL token for ${use} ${path}`))
      return encodeURIComponent(reply.json<{ token: string }>().token)
    }
    const events = await urlToken('/events', 'socket')
    assertEquals(await upgradeStatus(server.port, '/events'), 401, why('no credential'))
    assertEquals(await upgradeStatus(server.port, '/events', undefined, { Authorization: `Bearer ${session}` }), 101, why('a session header'))
    assertEquals(await upgradeStatus(server.port, `/events?token=${encodeURIComponent(session)}`), 401, why('a session in the URL'))
    assertEquals(await upgradeStatus(server.port, `/events?token=${await urlToken('/events', 'get')}`), 401, why('a token for a plain GET'))
    assertEquals(await upgradeStatus(server.port, `/events?token=${await urlToken('/rtc-signal', 'socket')}`), 401, why('a token for another path'))
    assertEquals(await upgradeStatus(server.port, `/events?token=${events}`), 101, why('a URL token for this socket'))
    assertEquals((await server.get(`/events?token=${events}`)).status, 401, why('and for nothing but its upgrade'))
    const signal = await urlToken('/rtc-signal', 'socket')
    assertEquals(await upgradeStatus(server.port, `/rtc-signal?role=capture&room=r1&clientId=c1&token=${signal}`), 101, why('/rtc-signal, its own query beside the token'))
  } finally {
    await server.stop()
  }
})
