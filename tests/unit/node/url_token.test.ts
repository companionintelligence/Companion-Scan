/**
 * URL tokens in the client (A-03, src/shared/url-token.ts): what a native shell puts in a URL that cannot carry a header
 * (a WebSocket, an image, a download link) in place of its session. The shell asks the server for a token of a few
 * minutes for one path and one use (POST /authenticate/url-token, tested in tests/unit/server/portal_auth.test.ts), with
 * the session as a Bearer header. The session itself is never put in a URL. Storage, Capacitor, location and fetch are
 * stand-ins, so this runs in Node.
 *
 * Run: npm run test:shell-session
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type LinkClick,
  type SignableLink,
  onLinkClick,
  signedHref,
  signedMediaUrl,
  signedWsUrl,
  urlTokenFor,
  urlTokenLease,
  urlTokenScope,
} from '../../../src/shared/url-token.ts'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../../../src/shared/storage-keys.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

interface Recorded {
  url: string
  method: string
  headers: Headers
  body: Record<string, unknown> | undefined
  credentials: RequestCredentials | undefined
}

/** How a stand-in server answers a request: its URL and, for a POST, its JSON body. */
type Respond = (url: string, body?: Record<string, unknown>) => Response

/** A server that hands out t1, t2, … for five minutes each. */
function mintsTokens(expiresIn = 300): Respond {
  let minted = 0
  return (url) => {
    if (!url.endsWith('/authenticate/url-token')) throw new Error(`unexpected request to ${url}`)
    return Response.json({ token: `t${++minted}`, expiresIn })
  }
}

let servers = 0

/**
 * A page: in a shell signed in with `session` (null: signed out) to a server of its own, so no test sees another's
 * tokens, or in a browser at https://scan.example. fetch answers with `respond`.
 */
function installPage(where: 'shell' | 'browser', respond: Respond, session: string | null = 'session-token') {
  const server = `https://scan-${++servers}.example`
  const storage = new Map<string, string>()
  if (where === 'shell') {
    storage.set(SCAN_SERVER_KEY, server)
    if (session) storage.set(SHELL_SESSION_KEY, session)
  }
  const requests: Recorded[] = []
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }),
    // The Android app's Capacitor: no Keychain plugin, so the session is the localStorage one, read at once.
    stubGlobal('Capacitor', where === 'shell' ? { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } : undefined),
    stubGlobal('location', where === 'shell'
      ? { protocol: 'https:', host: 'localhost' }
      : { protocol: 'https:', host: 'scan.example' }),
    stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input)
      const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
      requests.push({ url, method: init.method ?? 'GET', headers: new Headers(init.headers), body, credentials: init.credentials })
      return respond(url, body)
    }),
  ]
  return { server, storage, requests, restore: () => restores.forEach((put) => put()) }
}

/** Lets the work a call started without awaiting it run on. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 20 && !done(); i++) await settle()
}

// ── The path a token covers ─────────────────────────────────────────────────────────────────────────────────────────

test("a token covers one scan's files by name, a folder of frames, or a path of its own; world routes and other hosts get none", () => {
  assert.equal(urlTokenScope('/scans/room.glb'), '/scans/room.')
  assert.equal(urlTokenScope('/scans/room.floor-plan.2.svg'), '/scans/room.', "the scan's other files")
  assert.equal(urlTokenScope('/scans/room.glb?download=1#x'), '/scans/room.', 'the path only')
  assert.equal(urlTokenScope('/scans/my%20room.glb'), '/scans/my%20room.', 'as the URL carries it')
  assert.equal(urlTokenScope('/scans/room'), '/scans/room')
  assert.equal(urlTokenScope('/scans/.hidden'), '/scans/.hidden', 'a name that starts with a dot is its own scope')
  assert.equal(urlTokenScope('/scans/room/frames/000001.jpg', 'folder'), '/scans/room/frames/')
  assert.equal(urlTokenScope('/room.glb', 'folder'), null, 'never the whole server')
  assert.equal(urlTokenScope('/worlds/abc/scene.glb'), null, "a world route takes the world's own token")
  assert.equal(urlTokenScope('https://elsewhere.example/scans/room.glb'), null)
  assert.equal(urlTokenScope('//elsewhere.example/scans/room.glb'), null)
})

// ── Sockets and media ───────────────────────────────────────────────────────────────────────────────────────────────

test('in a shell a socket URL carries a URL token for its path, asked for with the session as a Bearer header, never the session', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    const url = await signedWsUrl('/events')
    assert.equal(url, `${page.server.replace('https', 'wss')}/events?token=t1`)
    const [ask] = page.requests
    assert.equal(ask!.url, `${page.server}/authenticate/url-token`)
    assert.equal(ask!.method, 'POST')
    assert.equal(ask!.headers.get('Authorization'), 'Bearer session-token')
    assert.equal(ask!.credentials, 'omit')
    assert.deepEqual(ask!.body, { path: '/events', use: 'socket' })

    assert.equal(
      await signedWsUrl('/rtc-signal?role=phone&room=a%20b'),
      `${page.server.replace('https', 'wss')}/rtc-signal?role=phone&room=a%20b&token=t2`,
      'the query stays, and the token covers the path',
    )
    assert.deepEqual(page.requests[1]!.body, { path: '/rtc-signal', use: 'socket' })
    assert.equal(page.requests.some((request) => request.url.includes('session-token')), false)
  } finally {
    page.restore()
  }
})

test('in a shell an image carries a URL token for its file or its folder; a world route keeps the world token', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    assert.equal(await signedMediaUrl('/scans/room/frames/000001.jpg', '', 'folder'), `${page.server}/scans/room/frames/000001.jpg?token=t1`)
    assert.equal(await signedMediaUrl('/scans/room/frames/000002.jpg', '', 'folder'), `${page.server}/scans/room/frames/000002.jpg?token=t1`, 'one token for the run of frames')
    assert.equal(await signedMediaUrl('/scans/room.floor-plan.1.svg', 'world-token'), `${page.server}/scans/room.floor-plan.1.svg?token=t2`)
    assert.deepEqual(page.requests.map((request) => request.body), [
      { path: '/scans/room/frames/', use: 'get' },
      { path: '/scans/room.', use: 'get' },
    ])
    assert.equal(await signedMediaUrl('/worlds/abc/scene.glb', 'world-token'), `${page.server}/worlds/abc/scene.glb?token=world-token`)
    assert.equal(page.requests.length, 2, 'nothing asked for a world route')
  } finally {
    page.restore()
  }
})

test('a token is handed out again while it has time left, asked for once by requests made together, and asked for afresh otherwise', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    const together = await Promise.all([urlTokenFor('/scans/room.', 'get'), urlTokenFor('/scans/room.', 'get')])
    assert.deepEqual(together, ['t1', 't1'])
    assert.equal(page.requests.length, 1)
    assert.equal(await urlTokenFor('/scans/room.', 'get'), 't1', 'held')
    assert.equal(await urlTokenFor('/scans/room.', 'socket'), 't2', 'a token is for one use')
    page.storage.set(SHELL_SESSION_KEY, 'next-session-token')
    assert.equal(await urlTokenFor('/scans/room.', 'get'), 't3', 'a new sign-in asks afresh')
  } finally {
    page.restore()
  }

  const short = installPage('shell', mintsTokens(20))
  try {
    assert.equal(await urlTokenFor('/events', 'socket'), 't1')
    assert.equal(await urlTokenFor('/events', 'socket'), 't2', 'a token with less than half a minute left is not handed out')
  } finally {
    short.restore()
  }
})

test('a lease is the token and when to ask again: half a minute before it lapses, from when urlTokenFor asks afresh', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    const before = Date.now()
    const lease = await urlTokenLease('/map-tiles/', 'get')
    const after = Date.now()
    assert.equal(lease?.token, 't1')
    assert.ok(lease!.renewAt >= before + 270_000 && lease!.renewAt <= after + 270_000, 'five minutes, less the half minute a held token keeps')
    assert.deepEqual(page.requests[0]!.body, { path: '/map-tiles/', use: 'get' }, 'one token for the folder of the tiles')
    assert.equal(await urlTokenFor('/map-tiles/', 'get'), 't1', 'the token held, handed out again while it has time left')
    assert.equal(page.requests.length, 1)
  } finally {
    page.restore()
  }
  const browser = installPage('browser', mintsTokens())
  try {
    assert.equal(await urlTokenLease('/map-tiles/', 'get'), null, 'a browser sends its cookie: no lease')
    assert.equal(browser.requests.length, 0)
  } finally {
    browser.restore()
  }
})

/** A server with no URL-token route (404), whose GET /authenticate/status answers `status`. */
function noUrlTokenRoute(status: () => Response): Respond {
  return (url) => (url.endsWith('/authenticate/status') ? status() : new Response('Not Found', { status: 404 }))
}

/** What the page asked, as method and path. */
function asked(page: { requests: Recorded[] }): string[] {
  return page.requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)
}

/** Collects what the page writes to console.warn. Returns the function that puts console.warn back. */
function collectWarnings(into: string[]): () => void {
  const warn = console.warn
  console.warn = (...args: unknown[]) => { into.push(args.map(String).join(' ')) }
  return () => { console.warn = warn }
}

test('a server that makes no URL tokens and has sign-in off (404, and its status says so) is asked once, and its URLs are as they were', async () => {
  const page = installPage('shell', noUrlTokenRoute(() => Response.json({ enabled: false })))
  try {
    assert.equal(await signedWsUrl('/events'), `${page.server.replace('https', 'wss')}/events`)
    assert.equal(await signedMediaUrl('/scans/room.floor-plan.1.svg', ''), `${page.server}/scans/room.floor-plan.1.svg`)
    assert.deepEqual(asked(page), ['POST /authenticate/url-token', 'GET /authenticate/status'], 'not asked again on this page')
    assert.equal(page.requests[1]!.credentials, 'omit')
  } finally {
    page.restore()
  }
})

test('a Scan server from before URL tokens (404 while its status says sign-in is on) is named in the console, and asked again a minute later, not once per page', async () => {
  let updated = false
  const mint = mintsTokens()
  const page = installPage('shell', (url, body) => {
    if (url.endsWith('/authenticate/status')) return Response.json({ enabled: true })
    return updated ? mint(url, body) : new Response('Not Found', { status: 404 })
  })
  const warnings: string[] = []
  const restoreWarn = collectWarnings(warnings)
  const now = Date.now
  let later = 0
  Date.now = () => now() + later
  const socket = `${page.server.replace('https', 'wss')}/events`
  try {
    assert.equal(await signedWsUrl('/events'), socket, 'no token to give: the URL goes without one, and that server refuses it')
    assert.deepEqual(asked(page), ['POST /authenticate/url-token', 'GET /authenticate/status'])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /update the Scan server/)
    assert.ok(warnings[0]!.includes(page.server), 'the console names the server')

    assert.equal(await signedMediaUrl('/scans/room.floor-plan.1.svg', ''), `${page.server}/scans/room.floor-plan.1.svg`)
    assert.equal(page.requests.length, 2, 'within the minute it is not asked again')

    later = 61_000
    assert.equal(await signedWsUrl('/events'), socket)
    assert.equal(page.requests.length, 4, 'a minute on it is asked again')
    assert.equal(warnings.length, 1, 'and named once a page')

    updated = true
    later = 122_000
    assert.equal(await signedWsUrl('/events'), `${socket}?token=t1`, 'once the server is updated, the URLs to it are signed')
  } finally {
    Date.now = now
    restoreWarn()
    page.restore()
  }
})

test('a 404 whose sign-in status cannot be read keeps nothing, and the next URL asks again', async () => {
  const page = installPage('shell', noUrlTokenRoute(() => { throw new TypeError('Load failed') }))
  const warnings: string[] = []
  const restoreWarn = collectWarnings(warnings)
  try {
    assert.equal(await signedWsUrl('/events'), `${page.server.replace('https', 'wss')}/events`)
    assert.equal(await signedWsUrl('/events'), `${page.server.replace('https', 'wss')}/events`)
    assert.deepEqual(asked(page), ['POST /authenticate/url-token', 'GET /authenticate/status', 'POST /authenticate/url-token', 'GET /authenticate/status'])
    assert.deepEqual(warnings, [])
  } finally {
    restoreWarn()
    page.restore()
  }
})

test('a refusal or an unreachable server gives no token, the URL goes without one, and the next URL asks again', async () => {
  let reachable = true
  const page = installPage('shell', () => {
    if (!reachable) throw new TypeError('Load failed')
    return Response.json({ error: 'Not signed in' }, { status: 401 })
  })
  try {
    assert.equal(await signedWsUrl('/events'), `${page.server.replace('https', 'wss')}/events`)
    reachable = false
    assert.equal(await signedWsUrl('/events'), `${page.server.replace('https', 'wss')}/events`)
    assert.equal(page.requests.length, 2)
  } finally {
    page.restore()
  }
})

test('a shell before sign-in, and a browser, ask for nothing: a browser sends its session cookie with these requests by itself', async () => {
  const signedOut = installPage('shell', mintsTokens(), null)
  try {
    assert.equal(await signedWsUrl('/events'), `${signedOut.server.replace('https', 'wss')}/events`)
    assert.equal(await urlTokenFor('/scans/room.', 'get'), null)
    assert.equal(signedOut.requests.length, 0)
  } finally {
    signedOut.restore()
  }

  const browser = installPage('browser', mintsTokens())
  try {
    assert.equal(await signedWsUrl('/events'), 'wss://scan.example/events')
    assert.equal(await signedMediaUrl('/scans/room.floor-plan.1.svg', ''), '/scans/room.floor-plan.1.svg')
    assert.equal(signedHref('/scans/room.glb', ''), '/scans/room.glb')
    assert.equal(await urlTokenFor('/scans/room.', 'get'), null)
    assert.equal(browser.requests.length, 0)
  } finally {
    browser.restore()
  }
})

// ── Links a person follows ──────────────────────────────────────────────────────────────────────────────────────────

test('a link is given a token the page holds with time left, and none otherwise: the tap signs it then', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    assert.equal(signedHref('/scans/room.glb', ''), `${page.server}/scans/room.glb`)
    await urlTokenFor('/scans/room.', 'get')
    assert.equal(signedHref('/scans/room.glb', ''), `${page.server}/scans/room.glb?token=t1`)
    assert.equal(signedHref('/scans/room.floor-plan.1.json', ''), `${page.server}/scans/room.floor-plan.1.json?token=t1`)
    assert.equal(signedHref('/scans/other.glb', ''), `${page.server}/scans/other.glb`)
  } finally {
    page.restore()
  }
})

/** A link on the page. Its click() is what a tap does: the page's capture listener sees it, then the link is followed unless held back. */
function fakeLink(href: string, fetchFn: typeof fetch) {
  const attributes = new Map([['href', href]])
  const followed: string[] = []
  const link: SignableLink & { followed: string[] } = {
    followed,
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => { attributes.set(name, value) },
    click() {
      const event = tap(link)
      onLinkClick(event, fetchFn)
      if (!event.defaultPrevented) followed.push(attributes.get('href')!)
    },
  }
  return link
}

/** A click on an element inside `link`. */
function tap(link: SignableLink): LinkClick & { stopped: boolean } {
  const event = {
    defaultPrevented: false,
    stopped: false,
    target: { closest: (selector: string) => (selector === 'a[href]' ? link : null) },
    preventDefault() { event.defaultPrevented = true },
    stopPropagation() { event.stopped = true },
  }
  return event
}

test('a tap on a link to the server without a token of time left is held back, signed, and followed once', async () => {
  const page = installPage('shell', mintsTokens())
  try {
    const link = fakeLink(`${page.server}/scans/room.glb`, fetch)
    const first = tap(link)
    onLinkClick(first, fetch)
    assert.equal(first.defaultPrevented, true)
    assert.equal(first.stopped, true, "the link's own listeners see only the click that follows")
    await until(() => link.followed.length > 0)
    assert.deepEqual(link.followed, [`${page.server}/scans/room.glb?token=t1`])
    assert.deepEqual(page.requests[0]!.body, { path: '/scans/room.', use: 'get' })

    link.click()
    assert.equal(link.followed.length, 2, 'a token with time left goes straight through')
    assert.equal(page.requests.length, 1)

    const lapsed = fakeLink(`${page.server}/scans/other.glb?download=1&token=lapsed`, fetch)
    lapsed.click()
    await until(() => lapsed.followed.length > 0)
    assert.deepEqual(lapsed.followed, [`${page.server}/scans/other.glb?download=1&token=t2`], 'a lapsed token is replaced')
  } finally {
    page.restore()
  }
})

test('a link that cannot be signed is followed as it is, and the server answers it', async () => {
  const page = installPage('shell', () => Response.json({ error: 'Not signed in' }, { status: 401 }))
  try {
    const link = fakeLink(`${page.server}/scans/room.glb`, fetch)
    link.click()
    await until(() => link.followed.length > 0)
    assert.deepEqual(link.followed, [`${page.server}/scans/room.glb`])
  } finally {
    page.restore()
  }
})

test("a world's link, a sign-in link, a link elsewhere and a click already handled are left to the browser", async () => {
  const page = installPage('shell', mintsTokens())
  try {
    for (const href of [
      `${page.server}/worlds/abc/export.glb?token=world-token`,
      `${page.server}/authenticate/oidc?shell=1`,
      'https://elsewhere.example/scans/room.glb',
      '/scans/room.glb',
    ]) {
      const event = tap(fakeLink(href, fetch))
      onLinkClick(event, fetch)
      assert.equal(event.defaultPrevented, false, href)
    }
    const handled = tap(fakeLink(`${page.server}/scans/room.glb`, fetch))
    handled.defaultPrevented = true
    onLinkClick(handled, fetch)
    assert.equal(handled.stopped, false)
    await settle()
    assert.equal(page.requests.length, 0)
  } finally {
    page.restore()
  }
})

// ── The session stays out of URLs ──────────────────────────────────────────────────────────────────────────────────

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : []
  })
}

test('the session is read only by api-base, the sign-in and the URL tokens, which send it as a header; nothing puts it in a URL', () => {
  const files = sourceFiles(join(ROOT, 'src'))
  const readers = files
    .filter((file) => /\bshellSessionToken\(/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(ROOT, file).split('\\').join('/'))
    .sort()
  assert.deepEqual(readers, ['src/shared/api-base.ts', 'src/shared/shell-sign-in.ts', 'src/shared/url-token.ts'])
  for (const file of files) {
    assert.equal(/\bwithSessionToken\b/.test(readFileSync(file, 'utf8')), false, `${relative(ROOT, file)} has no helper that puts the session in a URL`)
  }
  const urlToken = readFileSync(join(ROOT, 'src/shared/url-token.ts'), 'utf8')
  const sessionUses = urlToken.match(/\$\{session\}/g) ?? []
  assert.equal(sessionUses.length, 1, 'url-token.ts writes the session once')
  assert.ok(urlToken.includes('Authorization: `Bearer ${session}`'), 'and that is the Authorization header')
})
