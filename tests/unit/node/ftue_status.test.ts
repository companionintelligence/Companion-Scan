/**
 * The first-run status rows (src/ui/ftue-status.ts): what each state says, what
 * is read from each endpoint, and what can never reach the screen.
 *
 * Run: npm run test:ftue:status
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SERVER_NONE_SET,
  SIGN_IN_FAILED,
  SIGN_IN_HREF,
  drawFtueRows,
  fetchFtueSnapshot,
  ftueRowText,
  hideWithoutServer,
  siteHasNoServer,
  ftueRows,
  type FtueSnapshot,
} from '../../../src/ui/ftue-status.ts'
import { ACCOUNT_MANAGEMENT_URL } from '../../../src/ui/legal-notices.ts'
import { SERVER_ANSWERED_KEY } from '../../../src/shared/storage-keys.ts'

const MODEL = 'Ollama/qwen3-vl:4b'

/** A fetch stand-in that answers each path with a canned status and body, and records what was asked. */
function fakeFetch(routes: Record<string, { status?: number, body: unknown } | 'throw'>) {
  const asked: string[] = []
  const fetchFn = ((input: string | URL | Request): Promise<Response> => {
    const path = String(input)
    asked.push(path)
    const route = routes[path]
    if (route === 'throw' || route === undefined) return Promise.reject(new TypeError('network down'))
    const text = typeof route.body === 'string' ? route.body : JSON.stringify(route.body)
    return Promise.resolve(new Response(text, {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    }))
  }) as typeof fetch
  return { fetchFn, asked }
}

test('no endpoint answering is one row that names what is missing, not three unknowns', () => {
  const rows = ftueRows({ memory: null, engine: null, signIn: null })
  assert.equal(rows.length, 1)
  assert.equal(
    ftueRowText(rows[0]!),
    'Server None answered. Sign-in, saved projects and object labels need one.',
  )
  assert.equal(rows[0]!.link, undefined)
})

test('memory: says not connected, and sends the reader to Companion Hub', () => {
  const [row] = ftueRows({ memory: { enabled: false }, engine: null, signIn: null })
  assert.equal(ftueRowText(row!), 'Companion Memory Not connected. Connect Companion Memory in Companion Hub.')
})

test('memory: connected, configured but unreachable, and unavailable are three different rows', () => {
  const text = (memory: FtueSnapshot['memory']) => ftueRowText(ftueRows({ memory, engine: null, signIn: { enabled: false } })[0]!)
  assert.equal(text({ enabled: true, reachable: true }), 'Companion Memory Connected.')
  assert.equal(text({ enabled: true }), 'Companion Memory Connected.', 'no probe result still reads as configured')
  assert.equal(text({ enabled: true, reachable: false }), 'Companion Memory Set up, but not reachable.')
  assert.equal(text(null), 'Companion Memory Status unavailable.')
})

test('model: names the model without the Ollama prefix, and says whether it loaded', () => {
  const text = (engineLoadState: 'loading' | 'ready' | 'failed') =>
    ftueRowText(ftueRows({ memory: null, engine: { model: MODEL, engineLoadState }, signIn: null })[1]!)
  assert.equal(text('ready'), 'Model qwen3-vl:4b loaded.')
  assert.equal(text('loading'), 'Model Loading qwen3-vl:4b.')
})

test('model: a model that did not load says scans run server-only and get no object labels', () => {
  const failed = ftueRowText(ftueRows({ memory: null, engine: { model: MODEL, engineLoadState: 'failed' }, signIn: null })[1]!)
  assert.match(failed, /did not load/)
  assert.match(failed, /server-only mode/)
  assert.match(failed, /object labels will not be produced/)
})

test('sign-in: on gives a same-origin control that returns to the scanner; off says so', () => {
  const on = ftueRows({ memory: null, engine: null, signIn: { enabled: true } })[2]!
  assert.deepEqual(on.link, { href: SIGN_IN_HREF, text: 'Sign in with Companion Account' })
  assert.equal(on.label, undefined, 'the control names itself')
  assert.ok(SIGN_IN_HREF.startsWith('/') && !SIGN_IN_HREF.startsWith('//'), 'same origin')
  assert.ok(SIGN_IN_HREF.endsWith('redirect=%2F'), 'returns to the scanner root')

  const off = ftueRowText(ftueRows({ memory: null, engine: null, signIn: { enabled: false } })[2]!)
  assert.equal(off, 'Sign-in Off on this install.')
  assert.equal(ftueRows({ memory: { enabled: false }, engine: null, signIn: null })[2]!.text, 'Status unavailable.')
})

test('every state of every row is free of addresses and secrets', () => {
  const memories: FtueSnapshot['memory'][] = [null, { enabled: false }, { enabled: true }, { enabled: true, reachable: false }]
  const engines: FtueSnapshot['engine'][] = [null, { model: MODEL, engineLoadState: 'loading' }, { model: MODEL, engineLoadState: 'ready' }, { model: MODEL, engineLoadState: 'failed' }]
  const signIns: FtueSnapshot['signIn'][] = [
    null,
    { enabled: false },
    { enabled: true },
    { enabled: true, signedIn: true },
    { enabled: true, problem: SIGN_IN_FAILED },
  ]
  for (const memory of memories) for (const engine of engines) for (const signIn of signIns) {
    for (const row of ftueRows({ memory, engine, signIn })) {
      const shown = ftueRowText(row)
      assert.doesNotMatch(shown, /https?:|\/api|token|key/i, `"${shown}" must not show an address or a secret`)
    }
  }
})

test('sign-in: a held session says so and offers Sign out (GAP-04); a failed sign-in keeps the control and says so', () => {
  const signedIn = ftueRows({ memory: null, engine: null, signIn: { enabled: true, signedIn: true } })[2]!
  assert.equal(ftueRowText(signedIn), 'Sign-in Signed in. Sign out')
  assert.equal(signedIn.link, undefined, 'no second sign-in')
  assert.deepEqual(signedIn.control, { action: 'sign-out', text: 'Sign out' })
  const shell = ftueRows({ memory: null, engine: null, signIn: { enabled: true, signedIn: true } }, { origin: 'https://scan.example.ts.net:8443' })
  assert.deepEqual(shell[3], { ...signedIn, account: { href: ACCOUNT_MANAGEMENT_URL, text: 'Delete account' } },
    'the same row in a shell, after its Server row, with account deletion beside Sign out')

  const failed = ftueRows({ memory: null, engine: null, signIn: { enabled: true, problem: SIGN_IN_FAILED } })[2]!
  assert.deepEqual(failed.link, { href: SIGN_IN_HREF, text: SIGN_IN_FAILED })
})

test('fetch: reads the named fields only, so a URL or token in a reply cannot reach the screen', async () => {
  const { fetchFn, asked } = fakeFetch({
    '/memory/status': {
      body: { enabled: true, baseUrl: 'https://memory.example/api', sourceSystem: 'companion-scan', reachable: true },
    },
    '/health': { body: { status: 'ok', model: MODEL, modelReady: true, mode: 'ollama', engineLoadState: 'ready' } },
    '/authenticate/status': { body: { enabled: false, issuer: 'https://portal.example' } },
  })
  const snap = await fetchFtueSnapshot(fetchFn)

  assert.deepEqual(snap.memory, { enabled: true, reachable: true })
  assert.deepEqual(snap.engine, { model: MODEL, engineLoadState: 'ready' })
  assert.deepEqual(snap.signIn, { enabled: false })
  assert.equal(JSON.stringify(snap).includes('memory.example'), false, 'the configured address is never copied')
  assert.equal(JSON.stringify(snap).includes('portal.example'), false, 'the issuer is never copied')
  assert.deepEqual(asked.sort(), ['/authenticate/status', '/health', '/memory/status'], 'same-origin reads only')
})

test('fetch: a failure, a timeout-shaped throw, or a malformed reply becomes unavailable, never a throw', async () => {
  const { fetchFn } = fakeFetch({
    '/memory/status': { status: 500, body: { error: 'proxy' } },
    '/health': 'throw',
    '/authenticate/status': { body: 'not an object' },
  })
  const snap = await fetchFtueSnapshot(fetchFn)
  assert.deepEqual(snap, { memory: null, engine: null, signIn: null })
})

test('hideWithoutServer: only a 404 hides the control, since a static host has no server', async () => {
  const hiddenAfter = async (routes: Parameters<typeof fakeFetch>[0]) => {
    const el = { hidden: false }
    await hideWithoutServer(el, fakeFetch(routes).fetchFn)
    return el.hidden
  }
  assert.equal(await hiddenAfter({ '/health': { status: 404, body: '<!doctype html>' } }), true)
  assert.equal(await hiddenAfter({ '/health': { body: { status: 'ok' } } }), false)
  assert.equal(await hiddenAfter({ '/health': { status: 500, body: {} } }), false, 'a broken server is still a server')
  assert.equal(await hiddenAfter({ '/health': 'throw' }), false, 'offline says nothing about a server')
  await hideWithoutServer(null, fakeFetch({}).fetchFn)
})

/** Runs `run` with these globals in place and puts back what was there. */
async function withGlobals(values: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
  const saved = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  try {
    await run()
  } finally {
    for (const [name, had] of saved) {
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as unknown as Record<string, unknown>)[name]
    }
  }
}

test('siteHasNoServer: a site whose /health is a 404 has none, unless a Scan server answered this phone there before', async () => {
  const location = new URL('https://self-hosted.example')
  const answered = (origin: string) => ({ getItem: (key: string) => key === SERVER_ANSWERED_KEY ? JSON.stringify({ origin, at: 5 }) : null })
  const missing = (routes: Parameters<typeof fakeFetch>[0]) => siteHasNoServer(fakeFetch(routes).fetchFn)
  const notFound = { '/health': { status: 404, body: '<!doctype html>' } }
  await withGlobals({ location, localStorage: { getItem: () => null } }, async () => {
    assert.equal(await missing(notFound), true)
    assert.equal(await missing({ '/health': { status: 405, body: '<!doctype html>' } }), true)
    assert.equal(await missing({ '/health': { body: { status: 'ok' } } }), false)
    assert.equal(await missing({ '/health': { status: 502, body: {} } }), false, 'a proxy that can\'t reach the server')
    assert.equal(await missing({ '/health': 'throw' }), false, 'no answer says nothing')
  })
  await withGlobals({ location, localStorage: answered(location.origin) }, async () => {
    assert.equal(await missing(notFound), false, 'the server is away, as a Hub\'s is while the app restarts')
  })
  await withGlobals({ location, localStorage: answered('https://scan.example.ts.net') }, async () => {
    assert.equal(await missing(notFound), true, 'another server\'s answer doesn\'t count')
  })
})

test('a cold offline launch on the static PWA keeps first run local and hides server-only controls', async () => {
  const location = new URL('https://scan.ci.computer/?source=pwa')
  const offline = fakeFetch({ '/health': 'throw' }).fetchFn
  await withGlobals({ location, localStorage: { getItem: () => null } }, async () => {
    assert.equal(await siteHasNoServer(offline), true, 'show No server here and skip the photo consent prompt')
    const control = { hidden: false }
    await hideWithoutServer(control, offline)
    assert.equal(control.hidden, true)
    assert.equal(await siteHasNoServer(fakeFetch({ '/health': { body: { status: 'ok' } } }).fetchFn), false)
  })
  const localStorage = { getItem: (key: string) => key === SERVER_ANSWERED_KEY ? JSON.stringify({ origin: location.origin, at: 5 }) : null }
  await withGlobals({ location, localStorage }, async () => {
    assert.equal(await siteHasNoServer(offline), false, 'keep a previously confirmed server through a network outage')
    const control = { hidden: false }
    await hideWithoutServer(control, offline)
    assert.equal(control.hidden, false)
  })
})

test('siteHasNoServer: a phone app\'s server is never the page it runs from', async () => {
  await withGlobals({
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
    location: { origin: 'capacitor://localhost', protocol: 'capacitor:', hostname: 'localhost', port: '' },
    localStorage: { getItem: () => null },
  }, async () => {
    const { fetchFn, asked } = fakeFetch({ '/health': { status: 404, body: '' } })
    assert.equal(await siteHasNoServer(fetchFn), false)
    assert.deepEqual(asked, [])
  })
})

test('hideWithoutServer: a phone app with no server hides the control without asking its own bundle', async () => {
  await withGlobals({
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
    location: { protocol: 'capacitor:', hostname: 'localhost', port: '' },
    localStorage: { getItem: () => null },
  }, async () => {
    let asked = 0
    const el = { hidden: false }
    // What Capacitor's own bundle answers for /health: index.html with a 200.
    await hideWithoutServer(el, (async () => { asked += 1; return new Response('<!doctype html>', { status: 200 }) }) as typeof fetch)
    assert.equal(el.hidden, true)
    assert.equal(asked, 0)
  })
})

test('hideWithoutServer: a control hidden for a missing server comes back once one answers', async () => {
  // A shell whose person has just saved a server address asks again (src/main.ts).
  const el = { hidden: true }
  await hideWithoutServer(el, fakeFetch({ '/health': { body: { status: 'ok' } } }).fetchFn)
  assert.equal(el.hidden, false)
  const offline = { hidden: true }
  await hideWithoutServer(offline, fakeFetch({ '/health': 'throw' }).fetchFn)
  assert.equal(offline.hidden, true, 'offline still changes nothing')
})

test('fetch: an engine state the screen does not know is unavailable, not guessed', async () => {
  const { fetchFn } = fakeFetch({
    '/memory/status': { body: { enabled: false } },
    '/health': { body: { model: MODEL, engineLoadState: 'warming' } },
    '/authenticate/status': { body: { enabled: true } },
  })
  const snap = await fetchFtueSnapshot(fetchFn)
  assert.equal(snap.engine, null)
  assert.deepEqual(snap.signIn, { enabled: true })
})

// ── A native shell: its own Server row, naming the server the person set ─────────────────

const SERVER = 'https://scan.example.ts.net:8443'
const ANSWERED: FtueSnapshot = { memory: { enabled: true, reachable: true }, engine: { model: MODEL, engineLoadState: 'ready' }, signIn: { enabled: true } }

const LEGAL = { control: { action: 'legal', text: 'Legal notices' } }

test('shell: with no server set there is one Server row, and its control adds one', () => {
  const rows = ftueRows({ memory: null, engine: null, signIn: null }, { origin: null })
  assert.equal(rows.length, 2)
  assert.equal(ftueRowText(rows[0]!), `Server ${SERVER_NONE_SET} Add server`)
  assert.deepEqual(rows[0]!.control, { action: 'server', text: 'Add server' })
  assert.deepEqual(rows[1], LEGAL)
})

test('shell: a server that did not answer is named, and can be changed', () => {
  const rows = ftueRows({ memory: null, engine: null, signIn: null }, { origin: SERVER })
  assert.equal(rows.length, 2)
  assert.equal(
    ftueRowText(rows[0]!),
    'Server scan.example.ts.net:8443 did not answer. Sign-in, saved projects and object labels need it. Change',
  )
})

test('shell: a server that answered heads the three status rows', () => {
  const rows = ftueRows(ANSWERED, { origin: SERVER })
  assert.deepEqual(rows.map((row) => row.label ?? row.link?.text ?? row.control?.text), ['Server', 'Companion Memory', 'Model', 'Sign in with Companion Account', 'Legal notices'])
  assert.equal(ftueRowText(rows[0]!), 'Server scan.example.ts.net:8443 Change')
  assert.deepEqual(rows.slice(1, -1), ftueRows(ANSWERED), 'the status rows are the browser rows, word for word')
})

test('shell: the Server row shows the host the person typed, and no scheme, path or token', () => {
  for (const snapshot of [ANSWERED, { memory: null, engine: null, signIn: null }]) {
    const shown = ftueRowText(ftueRows(snapshot, { origin: SERVER })[0]!)
    assert.doesNotMatch(shown, /https?:|\/|token|key/i, `"${shown}"`)
  }
})

test('shell: every screen ends with the legal notices, the place the XR Engine licence asks an app to carry them', () => {
  for (const origin of [null, SERVER]) {
    for (const snapshot of [ANSWERED, { memory: null, engine: null, signIn: null }]) {
      const rows = ftueRows(snapshot, { origin })
      assert.deepEqual(rows.at(-1), LEGAL)
      assert.equal(ftueRowText(rows.at(-1)!), 'Legal notices')
    }
  }
})

test('browser: no control is drawn but a signed-in session\'s Sign out, so the hosted site keeps its rows', () => {
  for (const snapshot of [ANSWERED, { memory: null, engine: null, signIn: null }]) {
    assert.ok(ftueRows(snapshot).every((row) => row.control === undefined))
  }
  const signedIn = ftueRows({ ...ANSWERED, signIn: { enabled: true, signedIn: true } })
  assert.deepEqual(signedIn.map((row) => row.control?.action).filter(Boolean), ['sign-out'])
})

test('shell: a signed-in row offers account deletion, by the link Legal notices has, and keeps Sign out; no other row has the link', () => {
  const signedIn: FtueSnapshot = { ...ANSWERED, signIn: { enabled: true, signedIn: true } }
  const rows = ftueRows(signedIn, { origin: SERVER })
  assert.deepEqual(rows.filter((row) => row.account).map(ftueRowText), ['Sign-in Signed in. Delete account Sign out'])
  assert.deepEqual(rows.find((row) => row.account)?.control, { action: 'sign-out', text: 'Sign out' })
  assert.deepEqual(rows.find((row) => row.account)?.account, { href: ACCOUNT_MANAGEMENT_URL, text: 'Delete account' })
  assert.ok(ftueRows(signedIn).every((row) => !row.account), 'the hosted site keeps its rows')
  assert.ok(ftueRows(ANSWERED, { origin: SERVER }).every((row) => !row.account), 'signed out there is no account to delete')
})

test('shell: the account link is drawn in the signed-in row, and opens in the in-app browser sheet', async () => {
  class El {
    tag: string
    children: Array<El | string> = []
    textContent = ''
    className = ''
    href = ''
    target = ''
    rel = ''
    type = ''
    dataset: Record<string, string> = {}
    listeners: Array<(event: { preventDefault(): void }) => void> = []
    constructor(tag: string) { this.tag = tag }
    append(...nodes: Array<El | string>): void { this.children.push(...nodes) }
    setAttribute(): void {}
    addEventListener(_type: string, listener: (event: { preventDefault(): void }) => void): void { this.listeners.push(listener) }
    all(): El[] { return [this, ...this.children.flatMap((child) => (typeof child === 'string' ? [] : child.all()))] }
  }
  const names = ['Capacitor', 'document'] as const
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  const opened: string[] = []
  put('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { Browser: { open: async ({ url }: { url: string }) => { opened.push(url) } } } })
  put('document', { createElement: (tag: string) => new El(tag) })
  try {
    let drawn: El[] = []
    const list = { ownerDocument: {}, replaceChildren: (...items: El[]) => { drawn = items } }
    drawFtueRows(list as unknown as HTMLElement, ftueRows({ ...ANSWERED, signIn: { enabled: true, signedIn: true } }, { origin: SERVER }))
    const link = drawn.flatMap((item) => item.all()).find((node) => node.tag === 'a')
    assert.ok(link, 'a link is drawn')
    assert.deepEqual([link.textContent, link.href, link.target, link.rel], ['Delete account', ACCOUNT_MANAGEMENT_URL, '_blank', 'noopener noreferrer'])
    const signOut = drawn.flatMap((item) => item.all()).find((node) => node.tag === 'button' && node.textContent === 'Sign out')
    assert.equal(signOut?.dataset['action'], 'sign-out', 'and Sign out is drawn in the same list')
    let prevented = false
    link.listeners.forEach((listener) => listener({ preventDefault: () => { prevented = true } }))
    await new Promise((done) => setImmediate(done))
    assert.deepEqual([prevented, opened], [true, [ACCOUNT_MANAGEMENT_URL]])
  } finally {
    names.forEach((name, i) => {
      const had = saved[i]
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as unknown as Record<string, unknown>)[name]
    })
  }
})

test('shell: with no in-app browser the account link opens a tab that starts with this run of the app', (t) => {
  const names = ['Capacitor', 'document', 'window'] as const
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => names.forEach((name, i) => {
    const had = saved[i]
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as unknown as Record<string, unknown>)[name]
  }))
  class El {
    tag: string
    children: Array<El | string> = []
    textContent = ''
    className = ''
    href = ''
    target = ''
    rel = ''
    type = ''
    dataset: Record<string, string> = {}
    listeners: Array<(event: { preventDefault(): void }) => void> = []
    constructor(tag: string) { this.tag = tag }
    append(...nodes: Array<El | string>): void { this.children.push(...nodes) }
    setAttribute(): void {}
    addEventListener(_type: string, listener: (event: { preventDefault(): void }) => void): void { this.listeners.push(listener) }
    all(): El[] { return [this, ...this.children.flatMap((child) => (typeof child === 'string' ? [] : child.all()))] }
  }
  const followed: string[] = []
  const tab = { opener: {} as unknown, location: { href: '' }, document: { createElement: () => { const a = { href: '', rel: '', click: () => followed.push(a.href) }; return a }, body: { append(): void {} } } }
  put('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} })
  put('document', { createElement: (tag: string) => new El(tag) })
  put('window', { open: () => tab })
  let drawn: El[] = []
  const list = { ownerDocument: {}, replaceChildren: (...items: El[]) => { drawn = items } }
  drawFtueRows(list as unknown as HTMLElement, ftueRows({ ...ANSWERED, signIn: { enabled: true, signedIn: true } }, { origin: SERVER }))
  const link = drawn.flatMap((item) => item.all()).find((node) => node.tag === 'a')!
  let prevented = false
  link.listeners.forEach((listener) => listener({ preventDefault: () => { prevented = true } }))
  assert.deepEqual([prevented, tab.opener, followed], [true, null, [ACCOUNT_MANAGEMENT_URL]])
})

test('sign-in choices preserve the five-word browser row and stay available on a new phone', () => {
  const anonymous = { memory: null, engine: null, signIn: { enabled: true } }
  const row = ftueRows(anonymous, undefined, true)[2]!
  assert.equal(ftueRowText(row), 'Sign in Enter sign-in code')
  assert.equal(row.link?.href, SIGN_IN_HREF)
  assert.ok(ftueRows({ ...anonymous, signIn: { enabled: true, signedIn: true } }, undefined, true).every(row => !row.enterCode))
  const phone = ftueRows({ ...anonymous, signIn: null }, { origin: null, phone: true })
  assert.ok(phone.some(row => ftueRowText(row) === 'Scan sign-in QR'))
  assert.ok(phone.every(row => !row.enterCode))
})
