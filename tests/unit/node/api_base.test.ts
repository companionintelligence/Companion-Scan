/**
 * Where the Scan server is, as seen from the page (src/shared/api-base.ts): the URL
 * helpers, which native shell the page is in, and the server address a shell keeps on
 * the device. Storage, the shell globals and `location` are stand-ins, so this runs in Node.
 *
 * Run: npm run test:api-base
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SCAN_SERVER_CHANGE_EVENT,
  SHELL_SESSION_KEY,
  SHELL_SIGN_IN_PENDING_KEY,
  apiBase,
  apiCredentials,
  apiUrl,
  appHasNoServer,
  editorPath,
  isAndroidShell,
  isCapacitorShell,
  isDesktopShell,
  isNativeShell,
  openBundlePage,
  parseServerAddress,
  resolveApiCredentials,
  resolveApiUrl,
  resolveWsUrl,
  saveServerAddress,
  savedServerAddress,
  staticScanSite,
  wsUrl,
} from '../../../src/shared/api-base.ts'
import { PLACE_ACCESS_ENDED } from '../../../src/shared/place-access.ts'
import { SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'

const PAGE = { protocol: 'https:', host: 'scan.ci.computer' }

test('no base: server paths and sockets are the page-relative ones the hosted app already uses', () => {
  assert.equal(resolveApiUrl('', '/projects'), '/projects')
  assert.equal(resolveWsUrl('', '/events', PAGE), 'wss://scan.ci.computer/events')
  assert.equal(
    resolveWsUrl('', '/events', { protocol: 'http:', host: 'localhost:8000' }),
    'ws://localhost:8000/events',
  )
})

test('base: server paths get the server origin, and sockets switch to ws(s)', () => {
  const base = 'https://scan.example.ts.net'
  assert.equal(resolveApiUrl(base, '/projects'), 'https://scan.example.ts.net/projects')
  assert.equal(
    resolveApiUrl(base, '/scans/a%20b.glb?token=t'),
    'https://scan.example.ts.net/scans/a%20b.glb?token=t',
  )
  assert.equal(
    resolveWsUrl(base, '/rtc-signal?role=viewer&room=r1', PAGE),
    'wss://scan.example.ts.net/rtc-signal?role=viewer&room=r1',
  )
  assert.equal(
    resolveWsUrl('http://10.0.0.2:8000', '/events', { protocol: 'capacitor:', host: 'localhost' }),
    'ws://10.0.0.2:8000/events',
  )
})

test('absolute and protocol-relative URLs pass through unchanged', () => {
  const base = 'https://scan.example.ts.net'
  assert.equal(resolveApiUrl(base, 'https://other.example/x'), 'https://other.example/x')
  assert.equal(resolveApiUrl(base, '//cdn.example/x.js'), '//cdn.example/x.js')
})

test('credentials: cookies stay first-party without a base, and cross to a configured server', () => {
  assert.equal(resolveApiCredentials(''), 'same-origin')
  assert.equal(resolveApiCredentials('https://scan.example.ts.net'), 'include')
})

// ── The Scan server address a native shell keeps on the device ─────────────────────────────

/**
 * 'capacitor' is a Capacitor shell that does not say which platform it is (it answers isNativePlatform() only).
 * 'android' and 'ios' are what the bridge Capacitor injects into each app really answers: isNativePlatform() true,
 * and getPlatform() naming the platform.
 */
type Shell = 'browser' | 'capacitor' | 'android' | 'ios' | 'tauri'

/** Runs `body` as a page in `shell`, with an in-memory localStorage. Puts every global back afterwards. */
function asPage(shell: Shell, body: (storage: Map<string, string>, events: string[]) => void): void {
  const g = globalThis as unknown as Record<string, unknown>
  const storage = new Map<string, string>()
  const events: string[] = []
  const names = ['localStorage', 'Capacitor', '__TAURI_INTERNALS__', 'dispatchEvent', 'location']
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const put = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  put('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  put('dispatchEvent', (event: Event) => { events.push(event.type); return true })
  put('location', { protocol: 'https:', host: 'localhost', origin: 'https://localhost' })
  if (shell === 'capacitor') put('Capacitor', { isNativePlatform: () => true })
  else if (shell === 'android' || shell === 'ios') put('Capacitor', { isNativePlatform: () => true, getPlatform: () => shell })
  else delete g['Capacitor']
  if (shell === 'tauri') put('__TAURI_INTERNALS__', {})
  else delete g['__TAURI_INTERNALS__']
  try {
    body(storage, events)
  } finally {
    names.forEach((name, i) => {
      const had = saved[i]
      if (had) Object.defineProperty(globalThis, name, had)
      else delete g[name]
    })
  }
}

test('parseServerAddress: a bare host or host:port reads as https, and the result is an origin', () => {
  assert.deepEqual(parseServerAddress('scan.example.ts.net'), { ok: true, origin: 'https://scan.example.ts.net' })
  assert.deepEqual(parseServerAddress('  scan.example.ts.net:8443 '), { ok: true, origin: 'https://scan.example.ts.net:8443' })
  assert.deepEqual(parseServerAddress('HTTPS://Scan.Example.ts.net/'), { ok: true, origin: 'https://scan.example.ts.net' })
  assert.deepEqual(parseServerAddress('https://scan.example.ts.net:443'), { ok: true, origin: 'https://scan.example.ts.net' })
  assert.deepEqual(parseServerAddress('198.51.100.20:8443'), { ok: true, origin: 'https://198.51.100.20:8443' })
})

test('parseServerAddress: a space in the host is refused where the URL parser keeps it, as Chromium\'s does', () => {
  const NodeURL = globalThis.URL
  // Chromium reads `https://scan example` as the host `scan%20example`, where Node's parser throws.
  function ChromiumURL(input: string | URL) {
    const host = /^https:\/\/([^/?#]*)$/.exec(String(input))?.[1]
    if (!host?.includes(' ')) return new NodeURL(input)
    const escaped = host.replaceAll(' ', '%20')
    return { protocol: 'https:', hostname: escaped, host: escaped, username: '', password: '', pathname: '/', search: '', hash: '', origin: `https://${escaped}` }
  }
  globalThis.URL = ChromiumURL as unknown as typeof URL
  try {
    assert.deepEqual(parseServerAddress('scan example'), { ok: false, problem: 'not-a-url' })
    assert.deepEqual(parseServerAddress('https://scan example.ts.net'), { ok: false, problem: 'not-a-url' })
    assert.deepEqual(parseServerAddress('scan.example.ts.net'), { ok: true, origin: 'https://scan.example.ts.net' })
  } finally {
    globalThis.URL = NodeURL
  }
  assert.deepEqual(parseServerAddress('[2001:db8::20]:8443'), { ok: true, origin: 'https://[2001:db8::20]:8443' })
  assert.deepEqual(parseServerAddress('scan_box.local'), { ok: true, origin: 'https://scan_box.local' })
  assert.deepEqual(parseServerAddress('xn--bcher-kva.example'), { ok: true, origin: 'https://xn--bcher-kva.example' })
})

test('parseServerAddress: only https, and only an origin, is accepted', () => {
  const problem = (input: string, own?: string) => {
    const parsed = parseServerAddress(input, own)
    return parsed.ok ? 'ok' : parsed.problem
  }
  assert.equal(problem(''), 'empty')
  assert.equal(problem('   '), 'empty')
  assert.equal(problem('http://scan.example.ts.net'), 'not-https', 'plain http is refused, not upgraded')
  assert.equal(problem('ws://scan.example.ts.net'), 'not-https')
  assert.equal(problem('ftp://scan.example.ts.net'), 'not-https')
  assert.equal(problem('https://scan.example.ts.net/editor'), 'has-path', 'a page address is refused, not cut down')
  assert.equal(problem('https://scan.example.ts.net/?token=abc'), 'has-path')
  assert.equal(problem('https://scan.example.ts.net/#x'), 'has-path')
  assert.equal(problem('https://me:secret@scan.example.ts.net'), 'has-credentials')
  assert.equal(problem('https://'), 'not-a-url')
  assert.equal(problem('scan example'), 'not-a-url')
  assert.equal(problem('https://localhost', 'https://localhost'), 'own-origin', "the Android shell's own origin is not a server")
  assert.equal(problem('https://localhost:8443', 'https://localhost'), 'ok', 'another port on this device is')
})

test('a browser never reads a saved address: the public site keeps its page-relative URLs', () => {
  asPage('browser', (storage) => {
    storage.set(SCAN_SERVER_KEY, 'https://scan.example.ts.net')
    assert.equal(isNativeShell(), false)
    assert.equal(apiBase(), '')
    assert.equal(apiUrl('/projects'), '/projects')
    assert.equal(apiCredentials(), 'same-origin')
    assert.equal(wsUrl('/events'), 'wss://localhost/events')
    assert.equal(editorPath('?project=p1'), '/editor?project=p1', 'the server and Pages rewrite /editor')
  })
})

test('a static bundle stays local before any health probe, without changing a Hub or native app', () => {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let marked = true
  const head = { querySelector: (selector: string) =>
    marked && selector === 'meta[name="scan-static-site"][content="1"]' ? {} : null }
  try {
    Object.defineProperty(globalThis, 'document', { value: { head }, configurable: true })
    asPage('browser', () => {
      g.location = new URL('https://preview.example.org/?source=pwa')
      assert.equal(staticScanSite(), true)
      marked = false
      assert.equal(staticScanSite(), false, 'unknown origins can still run a Scan server')
      g.location = new URL('https://scan.ci.computer/')
      assert.equal(staticScanSite(), true, 'older public bundles still stay local')
    })
    marked = true
    for (const platform of ['android', 'ios', 'tauri'] as const) asPage(platform, () => {
      assert.equal(staticScanSite(), false)
    })
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else delete g.document
  }
})

for (const shell of ['capacitor', 'tauri'] as const) {
  test(`${shell}: server paths go to the saved address, and the editor is the bundled file`, () => {
    asPage(shell, (storage) => {
      assert.equal(isNativeShell(), true)
      assert.equal(isDesktopShell(), shell === 'tauri')
      assert.equal(apiBase(), '', 'nothing saved and no build default: no server yet')
      storage.set(SCAN_SERVER_KEY, 'https://scan.example.ts.net')
      assert.equal(savedServerAddress(), 'https://scan.example.ts.net')
      assert.equal(apiUrl('/projects'), 'https://scan.example.ts.net/projects')
      assert.equal(apiCredentials(), 'include')
      storage.set(SHELL_SESSION_KEY, 'tok')
      // The session goes in the Authorization header only. A socket's URL carries a URL token, which
      // src/shared/url-token.ts signedWsUrl asks for (A-03).
      assert.equal(wsUrl('/events'), 'wss://scan.example.ts.net/events', 'no session in a socket URL')
      assert.equal(editorPath('?project=p1'), '/viewer.html?project=p1', 'a shell has no /editor rewrite')
    })
  })
}

test('a page of the bundle opens in a tab of its own in a browser and in place of the page on screen in a shell', () => {
  for (const shell of ['browser', 'capacitor', 'tauri'] as const) {
    asPage(shell, () => {
      const calls: string[] = []
      const view = {
        open: (url: string, target: string, features: string) => { calls.push(`open ${url} ${target} ${features}`); return null },
        location: { assign: (url: string) => { calls.push(`assign ${url}`) } },
      } as unknown as Pick<Window, 'open' | 'location'>
      openBundlePage(view, '/agents.html?world=project-home')
      const opened = shell === 'browser' ? 'open /agents.html?world=project-home _blank noopener' : 'assign /agents.html?world=project-home'
      assert.deepEqual(calls, [opened], shell)
    })
  }
  asPage('tauri', () => { openBundlePage(null, '/agents.html') })
})

test('a saved value that no longer parses counts as no server', () => {
  asPage('capacitor', (storage) => {
    storage.set(SCAN_SERVER_KEY, 'http://scan.example.ts.net')
    assert.equal(savedServerAddress(), null)
    assert.equal(apiUrl('/projects'), '/projects')
  })
})

test("the desktop app alone reads back its own computer's server at http://localhost, which a Portal sign-in saves", () => {
  // src/shared/portal-device-sign-in.ts saves it for a server the Portal lists as on this machine; nothing else does.
  asPage('tauri', (storage) => {
    storage.set(SCAN_SERVER_KEY, 'http://localhost:8000')
    assert.equal(savedServerAddress(), 'http://localhost:8000')
    assert.equal(apiUrl('/projects'), 'http://localhost:8000/projects')
    assert.equal(wsUrl('/events'), 'ws://localhost:8000/events')
    // The app's content security policy admits http://localhost:* alone (desktop/src-tauri/tauri.conf.json).
    for (const elsewhere of ['http://127.0.0.1:8000', 'http://[::1]:8000', 'http://scan.example.ts.net', 'http://localhost:8000/editor']) {
      storage.set(SCAN_SERVER_KEY, elsewhere)
      assert.equal(savedServerAddress(), null, elsewhere)
    }
  })
  for (const shell of ['capacitor', 'android', 'ios'] as const) {
    asPage(shell, (storage) => {
      storage.set(SCAN_SERVER_KEY, 'http://localhost:8000')
      assert.equal(savedServerAddress(), null, `${shell}: a phone app uses no plain http server`)
    })
  }
  assert.equal(parseServerAddress('http://localhost:8000').ok, false, 'an address typed in is https, in the desktop app too')
})

test('saving a different server drops the old session and any sign-in in progress, and says so', () => {
  asPage('tauri', (storage, events) => {
    assert.equal(saveServerAddress('https://a.example.ts.net'), true)
    storage.set(SHELL_SESSION_KEY, 'token-for-a')
    storage.set(SHELL_SIGN_IN_PENDING_KEY, '{"verifier":"v"}')

    assert.equal(saveServerAddress('https://a.example.ts.net'), true)
    assert.equal(storage.get(SHELL_SESSION_KEY), 'token-for-a', 'the same server keeps its session')

    assert.equal(saveServerAddress('https://b.example.ts.net'), true)
    assert.equal(storage.get(SCAN_SERVER_KEY), 'https://b.example.ts.net')
    assert.equal(storage.has(SHELL_SESSION_KEY), false, "server a's token must never reach server b")
    assert.equal(storage.has(SHELL_SIGN_IN_PENDING_KEY), false)
    assert.deepEqual(events, [
      PLACE_ACCESS_ENDED, SCAN_SERVER_CHANGE_EVENT,
      SCAN_SERVER_CHANGE_EVENT, // saving the current server again keeps its access grant
      PLACE_ACCESS_ENDED, SCAN_SERVER_CHANGE_EVENT,
    ])
  })
})

test('saving into blocked storage reports false and changes nothing', () => {
  asPage('capacitor', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: () => null,
        setItem: () => { throw new Error('blocked') },
        removeItem: () => undefined,
      },
    })
    assert.equal(saveServerAddress('https://scan.example.ts.net'), false)
    assert.equal(apiBase(), '')
  })
})

// ── Which Capacitor shell: ARCore runs in the Android app alone ────────────────────────────

test('isAndroidShell: the Android app and nothing else, though iOS is a Capacitor shell too', () => {
  const expected: Record<Shell, boolean> = { browser: false, capacitor: false, android: true, ios: false, tauri: false }
  for (const [shell, isAndroid] of Object.entries(expected) as Array<[Shell, boolean]>) {
    asPage(shell, () => assert.equal(isAndroidShell(), isAndroid, shell))
  }
  // Why the predicate is its own: the bridge of the iOS app reports a native platform just as Android's does.
  asPage('ios', () => {
    assert.equal(isCapacitorShell(), true)
    assert.equal(isNativeShell(), true)
  })
  asPage('android', () => {
    assert.equal(isCapacitorShell(), true)
    assert.equal(isDesktopShell(), false)
  })
})

test('isAndroidShell: a Capacitor object that does not name Android is not Android', () => {
  asPage('browser', () => {
    const answers: Array<[string, unknown]> = [
      ['no object', undefined],
      ['null', null],
      ['an empty object', {}],
      ['a bridge that says it is native and not which platform', { isNativePlatform: () => true }],
      ['the web platform', { isNativePlatform: () => false, getPlatform: () => 'web' }],
      ['a platform that names nothing', { isNativePlatform: () => true, getPlatform: () => undefined }],
      // The shells nest: the Android app is a Capacitor shell, and a Capacitor shell is a native one.
      ['a bridge that names Android and says it is not native', { isNativePlatform: () => false, getPlatform: () => 'android' }],
    ]
    for (const [name, capacitor] of answers) {
      Object.defineProperty(globalThis, 'Capacitor', { value: capacitor, configurable: true, writable: true })
      assert.equal(isAndroidShell(), false, name)
    }
  })
})

// ── A phone app with no server ───────────────────────────────────────────────────────────

/** Puts the page at `location`, inside asPage(), which puts the real one back. */
function at(location: { protocol: string; hostname: string; port: string }): void {
  Object.defineProperty(globalThis, 'location', { value: location, configurable: true, writable: true })
}

/** Where each phone app serves its own bundle from (mobile/capacitor.config.ts). */
const BUNDLE = {
  ios: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
  android: { protocol: 'https:', hostname: 'localhost', port: '' },
} as const

test('appHasNoServer: a phone app on its own bundle with no server saved, until one is saved', () => {
  for (const shell of ['ios', 'android'] as const) {
    asPage(shell, () => {
      at(BUNDLE[shell])
      assert.equal(appHasNoServer(), true, shell)
      assert.equal(saveServerAddress('https://scan.example.ts.net'), true)
      assert.equal(appHasNoServer(), false, `${shell}: a saved server is a server`)
    })
  }
})

test('appHasNoServer: a browser, the desktop app and a shell page from a dev server all have a server', () => {
  for (const shell of ['browser', 'tauri'] as const) {
    asPage(shell, () => {
      at(BUNDLE.ios)
      assert.equal(appHasNoServer(), false, shell)
    })
  }
  asPage('android', () => {
    for (const page of [
      { protocol: 'https:', hostname: 'localhost', port: '5173' },
      { protocol: 'http:', hostname: 'localhost', port: '' },
      { protocol: 'https:', hostname: 'scan.example.ts.net', port: '' },
    ]) {
      at(page)
      assert.equal(appHasNoServer(), false, `${page.protocol}//${page.hostname}:${page.port}`)
    }
  })
})
