/**
 * Where the iOS app keeps its Companion session (A-03): in the Keychain, through the app's ScanKeychain plugin
 * (mobile/ios/App/App/ScanKeychainPlugin.swift), never in the web view's storage, which is backed up. The Android app
 * seals it with a Keystore key, through its ScanKeystore plugin (ScanKeystorePlugin.java), and keeps it in localStorage
 * only on a phone whose Keystore refuses it. The web side is src/shared/shell-session-store.ts. The desktop app has no
 * such plugin and keeps the token in localStorage, as before. The plugins, web storage, the Browser plugin and fetch are
 * stand-ins, so this runs in Node.
 *
 * Run: npm run test:shell-session
 */
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { saveServerAddress, shellSessionReady, shellSessionToken } from '../../../src/shared/api-base.ts'
import { SHELL_RETURN_PREFIX, beginShellSignIn, finishShellSignIn, installShellSession, shellSignedIn } from '../../../src/shared/shell-sign-in.ts'
import { dropShellSession, keepShellSession, type KeychainPlugin } from '../../../src/shared/shell-session-store.ts'
import { ONBOARDING_KEY, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../../../src/shared/storage-keys.ts'

const SERVER = 'https://scan.example.ts.net'
/** A one-time code has the shape of a PKCE value: 43 base64url characters. */
const CODE = 'A'.repeat(43)

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

/** A Keychain of one app: its items by key, the calls made to it, and the calls it refuses. */
interface FakeKeychain extends KeychainPlugin {
  items: Map<string, string>
  calls: string[]
  refuse: { get?: boolean; set?: boolean; remove?: boolean }
}

function fakeKeychain(items: Record<string, string> = {}): FakeKeychain {
  const keychain: FakeKeychain = {
    items: new Map(Object.entries(items)),
    calls: [],
    refuse: {},
    async get({ key }) {
      keychain.calls.push(`get ${key}`)
      if (keychain.refuse.get) throw new Error('The Keychain could not be read (-25308).')
      const value = keychain.items.get(key)
      return value === undefined ? {} : { value }
    },
    async set({ key, value }) {
      keychain.calls.push(`set ${key}`)
      if (keychain.refuse.set) throw new Error('The Keychain could not be written (-25291).')
      keychain.items.set(key, value)
    },
    async remove({ key }) {
      keychain.calls.push(`remove ${key}`)
      if (keychain.refuse.remove) throw new Error('The Keychain could not be cleared (-25291).')
      keychain.items.delete(key)
    },
  }
  return keychain
}

/** What the Keychain holds for the session: `{ server, token }`, or null. */
function keptIn(keychain: FakeKeychain): unknown {
  const value = keychain.items.get(SHELL_SESSION_KEY)
  return value === undefined ? null : JSON.parse(value)
}

interface Recorded { url: string; headers: Headers }

/** How a stand-in server answers a request: its URL and, for a POST, its JSON body. */
type Respond = (url: string, body?: Record<string, unknown>) => Response

const sendsNothing: Respond = (url) => {
  throw new Error(`unexpected request to ${url}`)
}

/**
 * A phone app: web storage holding `web` (by default the saved server), Capacitor with `keychain` as its ScanKeychain
 * plugin (iOS) or `plugins` (the Android app's, or none, with null for `keychain`), a Browser plugin that records what it
 * opens, and a fetch that answers with `respond`.
 */
function installPhone(keychain: KeychainPlugin | null, respond: Respond = sendsNothing, web: Record<string, string> = { [SCAN_SERVER_KEY]: SERVER },
  plugins: Record<string, unknown> = {}) {
  const storage = new Map(Object.entries(web))
  const opened: string[] = []
  const requests: Recorded[] = []
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }),
    stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      getPlatform: () => (keychain ? 'ios' : 'android'),
      Plugins: {
        ...(keychain ? { ScanKeychain: keychain } : {}),
        ...plugins,
        Browser: {
          open: async ({ url }: { url: string }) => { opened.push(url) },
          close: async () => undefined,
        },
      },
    }),
    stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input)
      requests.push({ url, headers: new Headers(init.headers) })
      const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
      return respond(url, body)
    }),
  ]
  return { storage, opened, requests, restore: () => restores.forEach((put) => put()) }
}

/** The state the app sent with the sign-in it opened: the server hands it back beside the code. */
function sentState(opened: string): string {
  return new URL(opened, 'https://unused.invalid').searchParams.get('state') ?? ''
}

/** Lets the work a call started without awaiting it (a Keychain removal, say) run to its end. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

test('on iOS a sign-in keeps the session in the Keychain, not in web storage, and sends it only as a Bearer header', async () => {
  const keychain = fakeKeychain()
  const phone = installPhone(keychain, (url) => {
    if (url.endsWith('/authenticate/shell/exchange')) return Response.json({ token: 'session-token' })
    if (url.endsWith('/authenticate/whoami')) return Response.json({ email: 'a@example.com' })
    throw new Error(`unexpected request to ${url}`)
  })
  try {
    await beginShellSignIn()
    assert.equal(await finishShellSignIn(`${SHELL_RETURN_PREFIX}?code=${CODE}&state=${sentState(phone.opened[0]!)}`), true)
    assert.deepEqual(keptIn(keychain), { server: SERVER, token: 'session-token' })
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false, 'web storage is backed up, and holds no token')
    assert.equal([...phone.storage.values()].some((value) => value.includes('session-token')), false)
    assert.equal(shellSessionToken(), 'session-token')

    assert.equal(await shellSignedIn(), true)
    const whoami = phone.requests.at(-1)!
    assert.equal(whoami.headers.get('Authorization'), 'Bearer session-token')
    assert.equal(phone.requests.some((request) => request.url.includes('session-token')), false, 'never in a URL')
  } finally {
    phone.restore()
  }
})

test('a session kept in the Keychain is read once per page, and is not used before the Keychain answers', async () => {
  const keychain = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  const phone = installPhone(keychain)
  try {
    assert.equal(shellSessionToken(), null, 'nothing is read before the Keychain answers')
    await shellSessionReady()
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'kept-token')
    assert.deepEqual(keychain.calls, [`get ${SHELL_SESSION_KEY}`])
  } finally {
    phone.restore()
  }
})

// ── Moving the token an older iOS build kept in web storage ───────────────────────────────────────────────────────────

test("an older iOS build's token is moved from web storage into the Keychain on the first read, then removed from web storage", async () => {
  const keychain = fakeKeychain()
  const phone = installPhone(keychain, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'old-token' })
  try {
    await shellSessionReady()
    assert.deepEqual(keptIn(keychain), { server: SERVER, token: 'old-token' })
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false)
    assert.equal(shellSessionToken(), 'old-token', 'the person is still signed in')
  } finally {
    phone.restore()
  }
})

test('a move the Keychain refuses leaves the old token in web storage, still used, until a sign-in replaces it', async () => {
  const keychain = fakeKeychain()
  keychain.refuse.set = true
  const phone = installPhone(keychain, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'old-token' })
  try {
    await shellSessionReady()
    assert.equal(phone.storage.get(SHELL_SESSION_KEY), 'old-token', 'nobody is signed out by a failed move')
    assert.equal(keychain.items.size, 0)
    assert.equal(shellSessionToken(), 'old-token')

    keychain.refuse.set = false
    assert.equal(await keepShellSession(SERVER, 'new-token'), true)
    assert.deepEqual(keptIn(keychain), { server: SERVER, token: 'new-token' })
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false, 'the old copy goes once the Keychain holds a session')
    assert.equal(shellSessionToken(), 'new-token')
  } finally {
    phone.restore()
  }
})

test('a Keychain that refuses a new session fails the sign-in, and the token is put nowhere else', async () => {
  const keychain = fakeKeychain()
  keychain.refuse.set = true
  const phone = installPhone(keychain, () => Response.json({ token: 'session-token' }))
  try {
    await beginShellSignIn()
    assert.equal(await finishShellSignIn(`${SHELL_RETURN_PREFIX}?code=${CODE}&state=${sentState(phone.opened[0]!)}`), false)
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false)
    assert.equal(keychain.items.size, 0)
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
})

// ── A backup restored to another phone, and a Keychain item that outlives the app ─────────────────────────────────────

test('a backup restored to another phone brings back web storage but no Keychain item, so the app asks for sign-in and sends nothing', async () => {
  // What an iCloud or Finder backup holds of this app: its web storage (the saved server, the onboarding flag, Places,
  // the upload queue). The session's Keychain item is AfterFirstUnlockThisDeviceOnly, so the new phone has none.
  const phone = installPhone(fakeKeychain(), sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [ONBOARDING_KEY]: '1' })
  try {
    assert.equal(await shellSignedIn(), false)
    assert.equal(shellSessionToken(), null)
    assert.equal(phone.requests.length, 0)
  } finally {
    phone.restore()
  }
})

test('a Keychain session for another server is dropped when the page reads it, and never sent', async () => {
  const cases: Array<[string, Record<string, string>]> = [
    ['another server is saved', { [SCAN_SERVER_KEY]: 'https://other.example' }],
    // Deleting the app deletes its web storage, but not its Keychain items: a reinstall has no server saved yet.
    ['a reinstall has saved no server yet', {}],
  ]
  for (const [why, web] of cases) {
    const keychain = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
    const phone = installPhone(keychain, sendsNothing, web)
    try {
      assert.equal(await shellSignedIn(), false, why)
      assert.equal(shellSessionToken(), null, why)
      assert.equal(phone.requests.length, 0, why)
      assert.equal(keychain.items.has(SHELL_SESSION_KEY), false, `${why}: removed`)
    } finally {
      phone.restore()
    }
  }
})

test('saving another server drops the Keychain session: at once for requests, then from the Keychain', async () => {
  const keychain = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  const phone = installPhone(keychain)
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'kept-token')
    assert.equal(saveServerAddress('https://other.example'), true)
    assert.equal(shellSessionToken(), null, 'the session is kept with the server that issued it')
    await settle()
    assert.equal(keychain.items.has(SHELL_SESSION_KEY), false)
  } finally {
    phone.restore()
  }
})

test("a token the server refuses is removed from the Keychain, but a refusal of an older token never erases a newer sign-in's", async () => {
  const keychain = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  const phone = installPhone(keychain, () => new Response('', { status: 401 }))
  try {
    assert.equal(await shellSignedIn(), false)
    assert.equal(keychain.items.size, 0)
    assert.equal(shellSessionToken(), null)

    assert.equal(await keepShellSession(SERVER, 'newer-token'), true)
    await dropShellSession('older-token')
    assert.deepEqual(keptIn(keychain), { server: SERVER, token: 'newer-token' })
    assert.equal(shellSessionToken(), 'newer-token')
  } finally {
    phone.restore()
  }
})

test('a token dropped before the page has read the Keychain leaves the Keychain alone: what it holds is not known to be that token', async () => {
  const keychain = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  const phone = installPhone(keychain)
  try {
    await dropShellSession('another-token')
    assert.deepEqual(keychain.calls, [])
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'kept-token')
  } finally {
    phone.restore()
  }
})

test('a Keychain that cannot be read, or does not answer within five seconds, is no session, and the page goes on', async () => {
  const unreadable = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  unreadable.refuse.get = true
  let phone = installPhone(unreadable)
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }

  const silent = fakeKeychain()
  silent.get = () => new Promise(() => undefined)
  mock.timers.enable({ apis: ['setTimeout'] })
  phone = installPhone(silent)
  try {
    const ready = shellSessionReady()
    mock.timers.tick(5_000)
    await ready
    assert.equal(shellSessionToken(), null)
  } finally {
    mock.timers.reset()
    phone.restore()
  }
})

test('a request made before the Keychain has answered waits for it, then carries the session', async () => {
  let answer: (value: { value?: string }) => void = () => undefined
  const keychain = fakeKeychain()
  keychain.get = () => new Promise((resolve) => { answer = resolve })
  const phone = installPhone(keychain, () => Response.json({}))
  try {
    installShellSession(SERVER)
    const request = fetch(`${SERVER}/projects`)
    await settle()
    assert.equal(phone.requests.length, 0, 'held until the Keychain answers')
    answer({ value: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
    await request
    assert.equal(phone.requests.length, 1)
    assert.equal(phone.requests[0]!.headers.get('Authorization'), 'Bearer kept-token')
    assert.equal(phone.requests[0]!.url, `${SERVER}/projects`)
  } finally {
    phone.restore()
  }
})

// ── The Android app ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A page of the Android app, whose ScanKeystore plugin is `keystore`. It answers get, set and remove as the Keychain's. */
const installAndroid = (keystore: FakeKeychain, respond?: Respond, web?: Record<string, string>, plugins: Record<string, unknown> = {}) =>
  installPhone(null, respond, web, { ScanKeystore: keystore, ...plugins })

/** The same phone's plugin as the app's next page meets it: the sealed values are still there, and nothing has been read. */
const nextPage = (keystore: FakeKeychain) => fakeKeychain(Object.fromEntries(keystore.items))

test('on Android a sign-in is sealed by ScanKeystore, not kept in web storage, and is there for the next page', async () => {
  const keystore = fakeKeychain()
  let phone = installAndroid(keystore, (url) => {
    if (url.endsWith('/authenticate/shell/exchange')) return Response.json({ token: 'session-token' })
    throw new Error(`unexpected request to ${url}`)
  })
  try {
    await beginShellSignIn()
    assert.equal(await finishShellSignIn(`${SHELL_RETURN_PREFIX}?code=${CODE}&state=${sentState(phone.opened[0]!)}`), true)
    assert.deepEqual(keptIn(keystore), { server: SERVER, token: 'session-token' })
    assert.equal([...phone.storage.values()].some((value) => value.includes('session-token')), false, 'no copy in web storage')
    assert.equal(shellSessionToken(), 'session-token')
  } finally {
    phone.restore()
  }
  phone = installAndroid(nextPage(keystore))
  try {
    assert.equal(shellSessionToken(), null, 'nothing is read before the Keystore answers')
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'session-token')
  } finally {
    phone.restore()
  }
})

test("an older Android build's token is moved from web storage into the Keystore on the first read, then removed from web storage", async () => {
  const keystore = fakeKeychain()
  let phone = installAndroid(keystore, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'old-token' })
  try {
    await shellSessionReady()
    assert.deepEqual(keptIn(keystore), { server: SERVER, token: 'old-token' })
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false)
    assert.equal(shellSessionToken(), 'old-token', 'the person is still signed in')
  } finally {
    phone.restore()
  }
  phone = installAndroid(nextPage(keystore))
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'old-token', 'and on the next page')
  } finally {
    phone.restore()
  }
})

test('an Android page that has no server sends no token and leaves it where it is, for the next page that has one', async () => {
  const sealed = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) })
  let phone = installAndroid(sealed, sendsNothing, {})
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
    assert.deepEqual(keptIn(sealed), { server: SERVER, token: 'kept-token' })
  } finally {
    phone.restore()
  }
  const keystore = fakeKeychain()
  phone = installAndroid(keystore, sendsNothing, { [SHELL_SESSION_KEY]: 'old-token' })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
    assert.equal(phone.storage.get(SHELL_SESSION_KEY), 'old-token', 'one from an older build is not sealed for no server')
    assert.equal(keystore.items.size, 0)
  } finally {
    phone.restore()
  }
  phone = installAndroid(nextPage(sealed))
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'kept-token')
  } finally {
    phone.restore()
  }
})

test('an Android phone whose Keystore refuses the token stays signed in, and can sign in, with web storage as before', async () => {
  const keystore = fakeKeychain()
  keystore.refuse.set = true
  let stopped = 0
  const ScanDelivery = { stage: async () => undefined, cancelAll: async () => { stopped++ } }
  const phone = installAndroid(keystore, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'old-token' }, { ScanDelivery })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'old-token', 'nobody is signed out by a failed move')

    assert.equal(await keepShellSession(SERVER, 'new-token'), true, 'nor kept from signing in')
    assert.equal(phone.storage.get(SHELL_SESSION_KEY), 'new-token')
    assert.equal(shellSessionToken(), 'new-token')
    assert.equal(stopped, 1, "a background send under the earlier sign-in stops: the plugin did not see this one's token")

    await dropShellSession('old-token')
    assert.equal(shellSessionToken(), 'new-token', "an older token's refusal leaves the newer sign-in alone")
    assert.equal(stopped, 1)
    await dropShellSession('new-token')
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false)
    assert.equal(shellSessionToken(), null)
    assert.equal(stopped, 2)
  } finally {
    phone.restore()
  }

  // The next page tries the Keystore again.
  const later = nextPage(keystore)
  const page = installAndroid(later, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'kept-token' })
  try {
    await shellSessionReady()
    assert.deepEqual(keptIn(later), { server: SERVER, token: 'kept-token' })
    assert.equal(page.storage.has(SHELL_SESSION_KEY), false)
  } finally {
    page.restore()
  }
})

test('a sign-in the Android Keystore refuses replaces the one sealed there, which does not come back when it ends', async () => {
  const keystore = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'earlier-token' }) })
  let phone = installAndroid(keystore)
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'earlier-token')
    keystore.refuse.set = true
    assert.equal(await keepShellSession(SERVER, 'new-token'), true)
    assert.equal(shellSessionToken(), 'new-token')
    assert.equal(keptIn(keystore), null)
    await dropShellSession('new-token')
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
  phone = installAndroid(nextPage(keystore))
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
})

test('an earlier Android sign-in still sealed beside a newer one that cannot be moved does not come back when the newer one ends', async () => {
  // The app was killed after a refused sign-in had gone to web storage and before the earlier one was removed.
  const keystore = fakeKeychain({ [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'earlier-token' }) })
  keystore.refuse.set = true
  let phone = installAndroid(keystore, sendsNothing, { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'newer-token' })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), 'newer-token')
    assert.equal(keptIn(keystore), null)
    await dropShellSession('newer-token')
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
  phone = installAndroid(nextPage(keystore))
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
})

test('a token sealed on Android that the server refuses, or that is signed out, leaves the Keystore', async () => {
  const kept = { [SHELL_SESSION_KEY]: JSON.stringify({ server: SERVER, token: 'kept-token' }) }
  let keystore = fakeKeychain(kept)
  let phone = installAndroid(keystore, () => new Response('', { status: 401 }))
  try {
    assert.equal(await shellSignedIn(), false)
    assert.equal(keystore.items.size, 0)
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
  keystore = fakeKeychain(kept)
  phone = installAndroid(keystore)
  try {
    await dropShellSession()
    assert.equal(keystore.items.size, 0)
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
})

test('a token sealed on Android that can no longer be opened is no session: the app asks for sign-in and sends nothing', async () => {
  const keystore = fakeKeychain()
  // As ScanKeystorePlugin.java answers once the Keystore key is gone or unusable. It has deleted the file by then.
  keystore.get = async () => ({ lost: true }) as { value?: string }
  const phone = installAndroid(keystore)
  try {
    assert.equal(await shellSignedIn(), false)
    assert.equal(phone.requests.length, 0)
    assert.equal(await keepShellSession(SERVER, 'new-token'), true, 'a new sign-in is sealed again')
    assert.deepEqual(keptIn(keystore), { server: SERVER, token: 'new-token' })
  } finally {
    phone.restore()
  }
})

// ── The desktop app ───────────────────────────────────────────────────────────────────────────────────────────────────

test('an app with neither plugin, as the desktop app, keeps the token in localStorage, as before', async () => {
  const phone = installPhone(null)
  try {
    assert.equal(await keepShellSession(SERVER, 'web-token'), true)
    assert.equal(phone.storage.get(SHELL_SESSION_KEY), 'web-token')
    assert.equal(shellSessionToken(), 'web-token', 'read at once: there is no store to wait for')
    await dropShellSession('another-token')
    assert.equal(phone.storage.get(SHELL_SESSION_KEY), 'web-token')
    await dropShellSession('web-token')
    assert.equal(phone.storage.has(SHELL_SESSION_KEY), false)
  } finally {
    phone.restore()
  }
})
