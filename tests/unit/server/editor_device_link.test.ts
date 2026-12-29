/**
 * What the server gives a device without a key (src/viewer/device-link.ts, for "Scan with a phone"), asked of the real
 * server with sign-in off and on, and with each of the two strict settings.
 *
 *   node --test tests/unit/server/editor_device_link.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { fetchDeviceAccess, type DeviceAccess } from '../../../src/viewer/device-link.ts'
import { companionSession, SIGN_IN_ON, startServer, type RunningServer } from './server_core_harness.ts'

const access = (signIn: DeviceAccess['signIn'], signedIn: boolean, keyless: DeviceAccess['keyless']): DeviceAccess => ({ signIn, signedIn, keyless })

test('the probes ask with no token, and whoami only when sign-in is on', async () => {
  const asked: Array<[string, RequestInit | undefined]> = []
  const reply = (status: number, body: unknown = {}) => Promise.resolve(new Response(JSON.stringify(body), { status }))
  const server = (answers: Record<string, () => Promise<Response>>) => ((path: string, init?: RequestInit) => {
    asked.push([path, init])
    return (answers[path] ?? (() => reply(404)))()
  }) as typeof fetch
  assertEquals(await fetchDeviceAccess('a b', server({ '/authenticate/status': () => reply(200, { enabled: false }), '/worlds/a%20b/share': () => reply(200) })),
    access('off', false, 'change'))
  assertEquals(asked.map(([path]) => path), ['/authenticate/status', '/worlds/a%20b/share'])
  assert(asked.every(([path, init]) => !path.includes('token') && !init?.headers), 'no key is sent')
  assertEquals(await fetchDeviceAccess('a', server({ '/authenticate/status': () => reply(200, { enabled: true }), '/authenticate/whoami': () => reply(401), '/worlds/a/share': () => reply(401) })),
    access('on', false, 'look'))
  // A server that cannot be reached answers nothing: nothing is claimed.
  assertEquals(await fetchDeviceAccess('a', (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch), access('unknown', false, 'unknown'))
})

/** fetch against the spawned server, with a session cookie when the page has one. */
function onServer(server: RunningServer, cookie?: string): typeof fetch {
  return ((path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: cookie ? { Cookie: cookie } : {} })) as typeof fetch
}

test('the real server, sign-in off: a device with no key may change the Place', async () => {
  const server = await startServer()
  try {
    assertEquals((await server.get('/authenticate/whoami')).status, 404)
    assertEquals((await server.get('/authenticate/whoami?optional=1')).status, 204)
    assertEquals((await server.get('/worlds/default')).status, 200)
    assertEquals(await fetchDeviceAccess('default', onServer(server)), access('off', false, 'change'))
  } finally {
    await server.stop()
  }
})

test('the real server, the strict settings with no sign-in: look only where the 3D can load without a key', async () => {
  for (const [env, keyless] of [[{ WORLD_STRICT_AUTH: '1' }, 'look'], [{ SCAN_REQUIRE_AUTH: '1' }, 'none']] as const) {
    const server = await startServer(env)
    try {
      // SCAN_REQUIRE_AUTH=1 refuses a world's record to a request with no key, as sign-in does. The read builds it all the same.
      assertEquals((await server.get('/worlds/default')).status, keyless === 'none' ? 401 : 200, JSON.stringify(env))
      assertEquals(await fetchDeviceAccess('default', onServer(server)), access('off', false, keyless), JSON.stringify(env))
      // The claim itself: a scan's address answers a keyless device only where the note says it can look.
      assertEquals((await server.get('/scans/none.glb')).status, keyless === 'look' ? 404 : 401, JSON.stringify(env))
    } finally {
      await server.stop()
    }
  }
})

test('the real server, sign-in on: a device with no key may only look, and a signed-in page, which holds a role, is told from one that is not', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    // With sign-in on a Place's record is refused to a request with no key and no session, so it is made with a session.
    assertEquals((await server.get('/worlds/default')).status, 401)
    assertEquals((await server.get('/worlds/default', { cookie })).status, 200)
    assertEquals(await fetchDeviceAccess('default', onServer(server)), access('on', false, 'look'))
    // The signed-in page's session goes with the probe and is a role in the Place (SSO-01): it may change things.
    assertEquals(await fetchDeviceAccess('default', onServer(server, cookie)), access('on', true, 'change'),
      'signing in gives an editor role in the Place, so the share route answers')
  } finally {
    await server.stop()
  }
})
