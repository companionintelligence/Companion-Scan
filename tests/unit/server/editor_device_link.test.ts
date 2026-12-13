/**
 * "Open on another device" (src/viewer/device-link.ts): the editor address it offers carries no key, and what it says
 * about that address is what the server answers, asked of the real server with sign-in off and on, and with each of the
 * two strict settings.
 *
 *   node --test tests/unit/server/editor_device_link.test.ts
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import { test } from 'node:test'
import { deviceEditorLink, deviceNote, fetchDeviceAccess, type DeviceAccess } from '../../../src/viewer/device-link.ts'
import { companionSession, SIGN_IN_ON, startServer, type RunningServer } from './server_core_harness.ts'

test('the link names the Place with ?project=, any other world with ?world=, and never carries a key', () => {
  const share = (world: string) => `https://scan.example:5173/editor?world=${world}&token=editor-1`
  assertEquals(deviceEditorLink(share('project-proj-1700000000000'), '?project=proj-1700000000000&token=owner-1', 'http://x'),
    'https://scan.example:5173/editor?project=proj-1700000000000')
  assertEquals(deviceEditorLink(share('project-proj-1700000000000'), '', 'http://x'),
    'https://scan.example:5173/editor?project=proj-1700000000000')
  assertEquals(deviceEditorLink(share('house'), '?world=house&token=viewer-1', 'http://x'), 'https://scan.example:5173/editor?world=house')
  assertEquals(deviceEditorLink(share('default'), '?project=proj-default', 'http://x'),
    'https://scan.example:5173/editor?world=default&project=proj-default', 'the default world filtered to a Place reopens as it is')
  assertEquals(deviceEditorLink(share('project-p1'), '?project=p1&mock=editor', 'http://x'), 'https://scan.example:5173/editor?project=p1')
  // A server behind a path prefix keeps it.
  assertEquals(deviceEditorLink('https://hub.example/apps/scan/editor?world=house&token=t', '', 'http://x'), 'https://hub.example/apps/scan/editor?world=house')
})

test('without share links (a view link may not read them) the page\'s own address and world are used', () => {
  assertEquals(deviceEditorLink(undefined, '?world=house&token=viewer-1', 'https://scan.example:5173/'), 'https://scan.example:5173/editor?world=house')
  assertEquals(deviceEditorLink('not a link', '?project=p1', 'http://192.168.1.20:8000'), 'http://192.168.1.20:8000/editor?project=p1')
  assertEquals(deviceEditorLink(undefined, '', 'http://192.168.1.20:8000'), 'http://192.168.1.20:8000/editor?world=default')
  for (const link of [deviceEditorLink(undefined, '?token=viewer-1', 'http://h'), deviceEditorLink('http://h/editor?world=a&token=b', '?token=c', 'http://h')]) {
    assert(!link.includes('token'), link)
  }
})

const access = (signIn: DeviceAccess['signIn'], signedIn: boolean, keyless: DeviceAccess['keyless']): DeviceAccess => ({ signIn, signedIn, keyless })

test('what is said under the code, and when there is none', () => {
  assertEquals(deviceNote(access('off', false, 'change'), 'this-computer', true).offer, false, 'a localhost code is no use to a phone')
  const signedOut = deviceNote(access('on', false, 'look'), 'tailnet', false)
  assertEquals([signedOut.offer, signedOut.tone], [false, 'check'])
  assertMatch(signedOut.text, /Sign in/)
  const signedIn = deviceNote(access('on', true, 'look'), 'tailnet', true)
  assertEquals(signedIn.offer, true)
  assertMatch(signedIn.text, /sign in with your Companion Account/i)
  // An account may edit every Place on the server (SSO-01): signing in there is what lets the device change things, so
  // the note no longer says to look for an Edit link.
  assertMatch(signedIn.text, /change names and positions/)
  assert(!/holds no key|Edit link/.test(signedIn.text), signedIn.text)
  assertMatch(deviceNote(access('off', false, 'change'), 'local-network', true).text, /anyone who can reach this address can open this place and change it/)
  // With no sign-in, a keyless device cannot edit but can still delete, so nothing says it can only look.
  const keyless = deviceNote(access('off', false, 'look'), 'local-network', true)
  assertEquals(keyless.tone, 'check')
  assertMatch(keyless.text, /cannot be changed with it.*can still delete its scans and Places/)
  assert(!/look and not/.test(keyless.text), keyless.text)
  // No 3D without a key: no code at all, and nothing says the other device can look.
  const none = deviceNote(access('off', false, 'none'), 'local-network', true)
  assertEquals([none.offer, none.tone], [false, 'check'])
  assertMatch(none.text, /only with a key.*links above/)
  assert(!deviceNote(access('off', false, 'none'), 'local-network', false).text.includes('above'))
  // The note points to the menu's Edit link only when the menu has one.
  assertMatch(deviceNote(access('off', true, 'look'), 'tailnet', true).text, /use the Edit link above/)
  const without = deviceNote(access('off', true, 'look'), 'tailnet', false).text
  assertMatch(without, /an Edit link is needed/)
  assert(!without.includes('above'), without)
  // With sign-in on it points to the account, with or without an Edit link in the menu.
  for (const editLink of [true, false]) assert(!/Edit link/.test(deviceNote(access('on', true, 'look'), 'tailnet', editLink).text))
  // Anything that could not be asked is said to be unknown, never that it works.
  for (const unknown of [access('unknown', false, 'change'), access('off', false, 'unknown')]) {
    const note = deviceNote(unknown, 'public', false)
    assertEquals(note.tone, 'check')
    assertMatch(note.text, /could not be checked/)
  }
})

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
      assertEquals((await server.get('/worlds/default')).status, 200)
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
    assertEquals((await server.get('/worlds/default')).status, 200)
    assertEquals(await fetchDeviceAccess('default', onServer(server)), access('on', false, 'look'))
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    // The signed-in page's session goes with the probe and is a role in the Place (SSO-01): it may change things.
    assertEquals(await fetchDeviceAccess('default', onServer(server, cookie)), access('on', true, 'change'),
      'signing in gives an editor role in the Place, so the share route answers')
  } finally {
    await server.stop()
  }
})
