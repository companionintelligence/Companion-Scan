/**
 * The scanner's account (src/ui/account-chip.ts, G11), and that neither Home (docs/factory/29-footprint-redesign/0004)
 * nor the walk (0008) has an account control of its own: which state each sign-in reads as, what
 * /authenticate/whoami is asked and how its answers read, the state the page keeps for Help, and the markup in
 * index.html. Playwright drives Settings' Account in tests/mock-account-chip.spec.ts. Every token and name here is made
 * up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/account_chip.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ACCOUNT_STATE_DATA,
  accountState,
  keepAccountState,
  readAccountState,
  watchAccountState,
  readWhoAmI,
  type AccountFacts,
  type AccountState,
  type WhoAmI,
} from '../../../src/ui/account-chip.ts'
import { SCAN_SERVER_CHANGE_EVENT } from '../../../src/shared/api-base.ts'
import { installShellSession } from '../../../src/shared/shell-sign-in.ts'
import type { PortalSession } from '../../../src/shared/portal-session.ts'
import { SIGN_IN_HREF } from '../../../src/ui/ftue-status.ts'
import { accountStep, signInView } from '../../../src/ui/portal-sign-in-dialog.ts'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const html = readFileSync(join(ROOT, 'index.html'), 'utf8')
/** The pages' one stylesheet: the scan page's rules are under `.page-scan`. */
const css = readFileSync(join(ROOT, 'public/styles/app.css'), 'utf8')

const PORTAL = 'https://portal.example.org'
const SCAN = 'https://scan.example.org'

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

/** In-memory web storage holding `items`. */
function webStorage(items: Record<string, string> = {}) {
  const map = new Map(Object.entries(items))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

/** A phone app with no Keychain plugin: its stores are web storage holding `items`. */
function installShell(items: Record<string, string> = {}): () => void {
  const restores = [
    stubGlobal('localStorage', webStorage(items)),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
  ]
  return () => restores.forEach((put) => put())
}

function session(overrides: Partial<PortalSession> = {}): PortalSession {
  return {
    portal: PORTAL,
    accessToken: 'access-token-secret',
    refreshToken: 'refresh-token-secret',
    expiresAt: Date.now() + 3_600_000,
    device: 'urn:ci:device:hub-1',
    scan: SCAN,
    account: 'Ada',
    ...overrides,
  }
}

/** /authenticate/whoami answering `status` and `body` (or nothing), and what it was asked. */
function whoamiRoute(status: number | 'no-answer', body: unknown = {}) {
  const asked: Array<{ url: string; credentials: RequestCredentials | undefined; authorization: string | null; cache: RequestCache | undefined }> = []
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), credentials: init?.credentials, authorization: new Headers(init?.headers).get('Authorization'), cache: init?.cache })
    if (status === 'no-answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { asked, fetchFn }
}

// ── The state ─────────────────────────────────────────────────────────────────────────────────────────────────────────

test('each sign-in reads as one of the account screen states: signed out, signed in as whom, or no Scan server found', () => {
  const state = (facts: Partial<AccountFacts>) => accountState({ shell: false, whoami: null, server: '', portal: null, ...facts })
  const cases: Array<[string, Partial<AccountFacts>, AccountState]> = [
    // A browser signs in at the server that served it.
    ['a browser signed in', { whoami: { account: 'Ada' } }, { state: 'signed-in', account: 'Ada' }],
    ['a browser signed in, whoami naming nobody', { whoami: { account: null } }, { state: 'signed-in', account: null }],
    ['a browser signed out', { whoami: 'signed-out' }, { state: 'signed-out' }],
    ['a browser on a server with sign-in off', { whoami: 'off' }, { state: 'hidden' }],
    ['a browser with no server answering (the public site)', { whoami: null }, { state: 'hidden' }],
    // A shell offers the Portal sign-in, which finds the server, so it is offered with no server or no answer too.
    ['a shell signed in at its server', { shell: true, whoami: { account: 'Ada' } }, { state: 'signed-in', account: 'Ada' }],
    ['a shell signed out', { shell: true, whoami: 'signed-out' }, { state: 'signed-out' }],
    ['a shell with no server set, or none answering', { shell: true, whoami: null }, { state: 'signed-out' }],
    ['a shell whose server has sign-in off', { shell: true, whoami: 'off' }, { state: 'hidden' }],
    // whoami decides first, as on the first-run row and the editor's chip: it answers for what the shell sends the server.
    ['a Portal sign-in that found its server', { shell: true, whoami: { account: 'Ada' }, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Ada' }],
    ['whoami names the account where the Portal sign-in did not', { shell: true, whoami: { account: 'Ada Lovelace' }, portal: { account: null, scan: SCAN } }, { state: 'signed-in', account: 'Ada Lovelace' }],
    ['the server in use refuses, though a Portal sign-in is held', { shell: true, whoami: 'signed-out', portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-out' }],
    ['sign-in off at the server in use, though a Portal sign-in is held', { shell: true, whoami: 'off', server: SCAN, portal: { account: null, scan: null } }, { state: 'hidden' }],
    // That server may be on a Companion Hub, whose own login the app passes with its Portal sign-in.
    ['the same, with the Portal sign-in that every request to that server carries', { shell: true, whoami: 'off', server: SCAN, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Ada' }],
    // Signed in at the server itself as someone else: requests carry that session, so the chip names its account.
    ['the Portal sign-in and whoami name two accounts', { shell: true, whoami: { account: 'Grace' }, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Grace' }],
    ['the same, with no Scan server found', { shell: true, whoami: { account: 'Grace' }, portal: { account: 'Ada', scan: null } }, { state: 'signed-in', account: 'Grace' }],
    // With no answer, or no server set to ask, the Portal sign-in the shell holds is what there is to show.
    ['a Portal sign-in the server has not answered for yet', { shell: true, whoami: null, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Ada' }],
    ['a Portal sign-in that found no Scan server', { shell: true, whoami: null, portal: { account: 'Ada', scan: null } }, { state: 'no-server', account: 'Ada' }],
    // A browser never holds a Portal sign-in: what one left in storage is not read there.
    ['a browser with a Portal sign-in in storage', { whoami: 'signed-out', portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-out' }],
    ['the same, on a server with sign-in off', { whoami: 'off', server: SCAN, portal: { account: 'Ada', scan: SCAN } }, { state: 'hidden' }],
  ]
  for (const [what, facts, expected] of cases) assert.deepEqual(state(facts), expected, what)
})

// ── The state kept for Help ───────────────────────────────────────────────────────────────────────────────────────

test("the state is kept on the page's <body data-account>, which Help reads; a page with no body is left alone", () => {
  const body = { dataset: {} as DOMStringMap }
  keepAccountState({ body }, { state: 'signed-in', account: 'Ada' })
  assert.equal(body.dataset[ACCOUNT_STATE_DATA], 'signed-in')
  keepAccountState({ body }, { state: 'hidden' })
  assert.equal(body.dataset[ACCOUNT_STATE_DATA], 'hidden')
  // The name stays out of the page: only the state is kept.
  assert.deepEqual(Object.keys(body.dataset), [ACCOUNT_STATE_DATA])
  keepAccountState({ body: null }, { state: 'signed-out' })
})

// ── whoami ────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("a browser asks its own server's whoami with its cookie, and reads each answer", async () => {
  const read = async (status: number | 'no-answer', body?: unknown): Promise<WhoAmI> => readWhoAmI(whoamiRoute(status, body).fetchFn)
  const route = whoamiRoute(200, { sub: 'user-1', name: 'Ada', email: 'ada@example.org' })
  assert.deepEqual(await readWhoAmI(route.fetchFn), { account: 'Ada' })
  assert.deepEqual(route.asked, [{ url: '/authenticate/whoami', credentials: 'same-origin', authorization: null, cache: 'no-store' }])
  assert.deepEqual(await read(200, { sub: 'user-1', email: ' ada@example.org ' }), { account: 'ada@example.org' }, 'the email when there is no name')
  assert.deepEqual(await read(200, { sub: 'user-1', name: '  ' }), { account: null }, 'signed in, naming nobody')
  assert.deepEqual(await read(200, null), { account: null })
  assert.equal(await read(401), 'signed-out')
  assert.equal(await read(403), 'signed-out', 'signed in, but not let in: the account screen is no help, the sign-in page is')
  assert.equal(await read(404), 'off', 'sign-in off on this install')
  assert.equal(await read(500), null)
  assert.equal(await read('no-answer'), null)
})

test('a shell asks the server it talks to, with its token as a Bearer header and no cookie, and asks nobody with no server set', async () => {
  let restore = installShell({ [SCAN_SERVER_KEY]: SCAN, [PORTAL_SESSION_KEY]: JSON.stringify(session()) })
  const route = whoamiRoute(200, { name: 'Ada' })
  const restoreFetch = stubGlobal('fetch', route.fetchFn)
  try {
    // The shell's own fetch adds the session to every request to its server; the chip goes through it, as the page does.
    installShellSession(SCAN)
    assert.deepEqual(await readWhoAmI(), { account: 'Ada' })
    assert.deepEqual(route.asked, [{ url: `${SCAN}/authenticate/whoami`, credentials: 'omit', authorization: 'Bearer access-token-secret', cache: 'no-store' }])
    // Past that fetch, the chip's request carries no session: it never reads the token itself (url_token.test.ts).
    const direct = whoamiRoute(200, { name: 'Ada' })
    await readWhoAmI(direct.fetchFn)
    assert.equal(direct.asked[0]?.authorization, null)
  } finally {
    restoreFetch()
    restore()
  }

  restore = installShell()
  try {
    const route = whoamiRoute(200, { name: 'Ada' })
    assert.equal(await readWhoAmI(route.fetchFn), null)
    assert.deepEqual(route.asked, [], "a shell's own origin is the app: there is no server to ask")
  } finally {
    restore()
  }
})

test("a shell's state reads the Portal sign-in it holds: who, and whether it found a Scan server", async () => {
  let restore = installShell({ [PORTAL_SESSION_KEY]: JSON.stringify(session({ scan: null })) })
  try {
    assert.deepEqual(await readAccountState(whoamiRoute(200).fetchFn), { state: 'no-server', account: 'Ada' })
  } finally {
    restore()
  }

  restore = installShell({ [SCAN_SERVER_KEY]: SCAN, [PORTAL_SESSION_KEY]: JSON.stringify(session()) })
  try {
    // whoami's name: it answers for the token the shell sent. With no answer, the sign-in's own name.
    assert.deepEqual(await readAccountState(whoamiRoute(200, { name: 'Ada Lovelace' }).fetchFn), { state: 'signed-in', account: 'Ada Lovelace' })
    assert.deepEqual(await readAccountState(whoamiRoute('no-answer').fetchFn), { state: 'signed-in', account: 'Ada' })
    assert.deepEqual(await readAccountState(whoamiRoute(401).fetchFn), { state: 'signed-out' }, 'the server refuses: signed out there')
    assert.deepEqual(await readAccountState(whoamiRoute(404).fetchFn), { state: 'signed-in', account: 'Ada' }, 'sign-in off there, and this sign-in goes with every request to it')
  } finally {
    restore()
  }

  // A sign-in that kept no name: whoami's stands in.
  const unnamed = session()
  delete unnamed.account
  restore = installShell({ [SCAN_SERVER_KEY]: SCAN, [PORTAL_SESSION_KEY]: JSON.stringify(unnamed) })
  try {
    assert.deepEqual(await readAccountState(whoamiRoute(200, { name: 'Ada Lovelace' }).fetchFn), { state: 'signed-in', account: 'Ada Lovelace' })
  } finally {
    restore()
  }

  restore = installShell({ [SCAN_SERVER_KEY]: SCAN })
  try {
    assert.deepEqual(await readAccountState(whoamiRoute(401).fetchFn), { state: 'signed-out' })
    assert.deepEqual(await readAccountState(whoamiRoute(404).fetchFn), { state: 'hidden' })
  } finally {
    restore()
  }
})

// ── The server in use decides ─────────────────────────────────────────────────────────────────────────────────────────
// The first-run row and the editor's chip say what the server in use says; the chip once said "signed in" for any Portal
// sign-in held, whatever that server answered (W4 review). Each case below is one way the two parted.

const OTHER = 'https://other-scan.example.org'

/** readAccountState in a phone app that holds `kept` as its Portal sign-in and talks to `server`, whose whoami answers `status`. */
async function shellState(server: string, kept: PortalSession, status: number | 'no-answer', body?: unknown): Promise<AccountState> {
  const restore = installShell({ [SCAN_SERVER_KEY]: server, [PORTAL_SESSION_KEY]: JSON.stringify(kept) })
  try {
    return await readAccountState(whoamiRoute(status, body).fetchFn)
  } finally {
    restore()
  }
}

test('the Portal found one server and the person set another, which gets no Portal token and answers 401: signed out', async () => {
  const chip = await shellState(OTHER, session({ scan: SCAN }), 401)
  assert.deepEqual(chip, { state: 'signed-out' })
})

test('the server in use has sign-in off: a Portal sign-in it is not sent is nothing to show or end there', async () => {
  assert.deepEqual(await shellState(OTHER, session({ scan: SCAN }), 404), { state: 'hidden' })
  assert.deepEqual(await shellState(SCAN, session({ scan: null }), 404), { state: 'hidden' })
})

test('the server in use refuses the Portal token: signed out', async () => {
  assert.deepEqual(await shellState(SCAN, session({ scan: SCAN, scanCheck: 'refused' }), 401), { state: 'signed-out' })
})

test("no Scan server was found, and the person signed in at a server itself, which answers: signed in, not 'No server'", async () => {
  const chip = await shellState(OTHER, session({ scan: null }), 200, { name: 'Ada' })
  assert.deepEqual(chip, { state: 'signed-in', account: 'Ada' })
})

test("signed in at the server in use as another account: that account is named, as the editor's chip does", async () => {
  const chip = await shellState(SCAN, session({ scan: SCAN, account: 'Ada' }), 200, { name: 'Grace' })
  assert.deepEqual(chip, { state: 'signed-in', account: 'Grace' })
})

test("signed out at the server in use with a Portal sign-in held: the account screen shows that sign-in and offers the server's own", async () => {
  const kept = session({ scan: SCAN })
  const chip = await shellState(OTHER, kept, 401)
  assert.deepEqual(chip, { state: 'signed-out' })
  // Signed out, the account screen is opened with no name and shows the sign-in the device holds.
  const step = accountStep({ account: null, signedIn: false }, kept)
  assert.ok(step, 'the account screen, not a new code')
  const view = signInView(step, { now: Date.now(), server: OTHER, phone: true })
  const words = view.parts.map((part) => part.text)
  assert.equal(words[0], 'Signed in as Ada.')
  assert.ok(words.includes('This device now talks to other-scan.example.org, which does not get this sign-in.'), words.join(' | '))
  assert.ok(view.actions.includes('server-sign-in'), 'Sign in at <host> instead')
  assert.ok(view.actions.includes('sign-out'))
})

// ── Read again ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('the state is read at once, and again for a new Scan server: sign-in turned off there is hidden', async () => {
  const listeners = new Map<string, () => void>()
  const body = { dataset: {} as DOMStringMap }
  let status = 401
  const restores = [
    stubGlobal('fetch', async () => new Response('{}', { status })),
    stubGlobal('addEventListener', (type: string, run: () => void) => { listeners.set(type, run) }),
  ]
  try {
    watchAccountState({ body })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(body.dataset[ACCOUNT_STATE_DATA], 'signed-out')
    status = 404
    listeners.get(SCAN_SERVER_CHANGE_EVENT)?.()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(body.dataset[ACCOUNT_STATE_DATA], 'hidden')
  } finally {
    restores.forEach((put) => put())
  }
})

// ── The markup ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The element with `id`, from its start tag to its end tag (no nesting of the same tag inside). */
function element(id: string, tag: string): string {
  const start = html.indexOf(`<${tag} id="${id}"`)
  assert.notEqual(start, -1, `index.html has <${tag} id="${id}">`)
  const end = html.indexOf(`</${tag}>`, start)
  return html.slice(start, end + tag.length + 3)
}

test('Home has no account chip: its Settings opens Settings, which holds Account', () => {
  assert.doesNotMatch(html, /start-account-chip/)
  assert.doesNotMatch(css, /start-account-chip/)
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  const home = main.slice(main.indexOf('\nfunction mountHomePage('))
  assert.match(home, /settings: \(\) => \{ openHomeSettings\(\) \}/)
  // A sign-in, a sign-out or a new server there reads the account again (0005). So does the overlay Help and tips opens.
  const settings = main.slice(main.indexOf('\nfunction openHomeSettings('), main.indexOf('\nfunction mountHomePage('))
  assert.match(settings, /changed: \(\) => \{\n\s+void refreshAccountState\(\)/)
  assert.match(settings, /help: \(\) => \{ void runOnboarding\(\)\.then\(\(\) => refreshAccountState\(\)\) \}/)
})

test('the walk has no Account item: Account is in Settings, and More\'s Scanning tips opens Help', () => {
  // Account is in Settings (ticket 0005).
  assert.ok(!html.includes('id="account-rail-btn"'), 'not in index.html')
  assert.ok(!html.includes('id="help-rail-btn"'), 'Help is More\'s Scanning tips')
  const sheets = readFileSync(join(ROOT, 'src/ui/fp/walk-sheets.ts'), 'utf8')
  assert.match(sheets, /fpRow\(doc, \{ title: WALK_COPY\.tips, icon: 'circle-help', trailing: \{ kind: 'chevron' \}, onClick: go\(deps\.tips\) \}\)/)
})

test('the scanner reads the account before the boot can give up, and again after a sign-in anywhere', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  const mounted = main.indexOf('watchAccountState()')
  assert.ok(mounted !== -1 && mounted < main.indexOf('if (!window.isSecureContext) {'), 'before the insecure-context return')
  assert.match(main, /tips: \(\) => openHelp\('scanner', document, backStack\(\)\),/)
  const wire = main.slice(main.indexOf('\nfunction wireOnboarding('), main.indexOf('\nfunction runOnboarding('))
  // Four: the shell sign-in's return, a resumed Portal sign-in, the overlay closing when the boot opened it (a sign-in
  // on its second step) and the first run ending (a sign-in on its own page). Home's Connect and Settings read it again
  // (mountHomePage, openHomeSettings).
  assert.equal(wire.split('refreshAccountState()').length - 1, 4)
})
