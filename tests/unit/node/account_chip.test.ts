/**
 * The scanner's Companion Account chip on the start screen and Account in the More sheet (src/ui/account-chip.ts, G11):
 * which state each sign-in shows, that its words are the account screen's own (src/ui/portal-sign-in-dialog.ts), what
 * /authenticate/whoami is asked and how its answers read, what a click opens, and the markup in index.html. Playwright
 * drives both in tests/mock-account-chip.spec.ts. Every token and name here is made up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/account_chip.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ACCOUNT_CHIP_ID,
  ACCOUNT_ITEM_ID,
  accountScreenOptions,
  accountState,
  accountSummary,
  chipLabel,
  drawAccountControls,
  itemText,
  mountAccountControls,
  opensAccountScreen,
  readAccountState,
  readWhoAmI,
  type AccountDocument,
  type AccountFacts,
  type AccountState,
  type WhoAmI,
} from '../../../src/ui/account-chip.ts'
import { SCAN_SERVER_CHANGE_EVENT } from '../../../src/shared/api-base.ts'
import { installShellSession } from '../../../src/shared/shell-sign-in.ts'
import type { PortalSession } from '../../../src/shared/portal-session.ts'
import { SIGN_IN_HREF } from '../../../src/ui/ftue-status.ts'
import { accountStep, NO_SCAN_SERVER_TEXT, signInView, type ViewContext } from '../../../src/ui/portal-sign-in-dialog.ts'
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
  const state = (facts: Partial<AccountFacts>) => accountState({ shell: false, whoami: null, portal: null, ...facts })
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
    ['sign-in off at the server in use, though a Portal sign-in is held', { shell: true, whoami: 'off', portal: { account: null, scan: null } }, { state: 'hidden' }],
    // Signed in at the server itself as someone else: requests carry that session, so the chip names its account.
    ['the Portal sign-in and whoami name two accounts', { shell: true, whoami: { account: 'Grace' }, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Grace' }],
    ['the same, with no Scan server found', { shell: true, whoami: { account: 'Grace' }, portal: { account: 'Ada', scan: null } }, { state: 'signed-in', account: 'Grace' }],
    // With no answer, or no server set to ask, the Portal sign-in the shell holds is what there is to show.
    ['a Portal sign-in the server has not answered for yet', { shell: true, whoami: null, portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-in', account: 'Ada' }],
    ['a Portal sign-in that found no Scan server', { shell: true, whoami: null, portal: { account: 'Ada', scan: null } }, { state: 'no-server', account: 'Ada' }],
    // A browser never holds a Portal sign-in: what one left in storage is not read there.
    ['a browser with a Portal sign-in in storage', { whoami: 'signed-out', portal: { account: 'Ada', scan: SCAN } }, { state: 'signed-out' }],
  ]
  for (const [what, facts, expected] of cases) assert.deepEqual(state(facts), expected, what)
})

test("the chip and the item say what the account screen says, in the screen's own words", () => {
  const context: ViewContext = { now: Date.now(), server: SCAN, phone: true }
  const screen = (account: string | null, kept: PortalSession | null) =>
    signInView({ step: 'account', account, session: kept }, context).parts.map((part) => part.text)

  // Signed in: the screen's first line, word for word.
  const named: AccountState = { state: 'signed-in', account: 'Ada' }
  assert.equal(accountSummary(named), screen('Ada', session())[0])
  assert.equal(accountSummary(named), 'Signed in as Ada.')
  assert.equal(accountSummary({ state: 'signed-in', account: null }), screen(null, null)[0])
  assert.equal(accountSummary({ state: 'signed-in', account: null }), 'Signed in.')

  // No Scan server found: the screen's first line and its line about the server.
  const unfound = screen('Ada', session({ scan: null }))
  const noServer = accountSummary({ state: 'no-server', account: 'Ada' })
  assert.ok(unfound.includes(NO_SCAN_SERVER_TEXT))
  assert.equal(noServer, `${unfound[0]} ${NO_SCAN_SERVER_TEXT}`)
  assert.equal(noServer, 'Signed in as Ada. No Scan server was found for this sign-in.')

  // Signed out.
  assert.equal(accountSummary({ state: 'signed-out' }), 'Not signed in.')

  // The start-screen chip's accessible name and tooltip, and the More item's name and the short state under its caption.
  assert.equal(chipLabel(named), 'Companion Account: Signed in as Ada.')
  assert.equal(chipLabel({ state: 'signed-out' }), 'Companion Account: Not signed in.')
  assert.deepEqual(itemText(named), { label: 'Account: Signed in as Ada.', state: 'Ada' })
  assert.deepEqual(itemText({ state: 'signed-in', account: null }), { label: 'Account: Signed in.', state: 'Signed in' })
  assert.deepEqual(itemText({ state: 'no-server', account: 'Ada' }), { label: `Account: Signed in as Ada. ${NO_SCAN_SERVER_TEXT}`, state: 'No server' })
  assert.deepEqual(itemText({ state: 'signed-out' }), { label: 'Account: Not signed in.', state: 'Sign in' })
})

// ── Drawing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A stand-in for one control: what drawAccountControls sets on it. */
function fakeControl(withState: boolean) {
  const attributes = new Map<string, string>()
  const state = { textContent: '' as string | null }
  return {
    hidden: true,
    dataset: {} as DOMStringMap,
    attributes,
    state,
    setAttribute(name: string, value: string) { attributes.set(name, value) },
    removeAttribute(name: string) { attributes.delete(name) },
    querySelector(selector: string) { return withState && selector === '.rail-state' ? state : null },
  }
}

function fakeDocument() {
  const chip = fakeControl(false)
  const item = fakeControl(true)
  const doc: AccountDocument = { getElementById: (id) => (id === ACCOUNT_CHIP_ID ? chip : id === ACCOUNT_ITEM_ID ? item : null) }
  return { doc, chip, item }
}

test('drawing puts the state on both controls: shown or hidden, its colour, its words', () => {
  const { doc, chip, item } = fakeDocument()
  drawAccountControls(doc, { state: 'signed-in', account: 'Ada' })
  assert.equal(chip.hidden, false)
  assert.equal(chip.dataset['state'], 'signed-in')
  assert.equal(chip.attributes.get('aria-label'), 'Companion Account: Signed in as Ada.')
  assert.equal(chip.attributes.get('title'), 'Companion Account: Signed in as Ada.')
  assert.equal(item.hidden, false)
  assert.equal(item.dataset['state'], 'signed-in')
  assert.equal(item.attributes.get('aria-label'), 'Account: Signed in as Ada.')
  assert.equal(item.state.textContent, 'Ada')

  drawAccountControls(doc, { state: 'no-server', account: 'Ada' })
  assert.equal(chip.dataset['state'], 'no-server')
  assert.equal(item.state.textContent, 'No server')

  drawAccountControls(doc, { state: 'hidden' })
  assert.equal(chip.hidden, true)
  assert.equal(item.hidden, true)

  // A page without the controls (the editor, say) is left alone.
  drawAccountControls({ getElementById: () => null }, { state: 'signed-out' })
})

test('the controls say they open a dialog only when they do: a browser that is not signed in goes to a page', () => {
  const { doc, chip, item } = fakeDocument()
  drawAccountControls(doc, { state: 'signed-in', account: 'Ada' })
  assert.equal(chip.attributes.get('aria-haspopup'), 'dialog')
  assert.equal(item.attributes.get('aria-haspopup'), 'dialog')
  drawAccountControls(doc, { state: 'signed-out' })
  assert.equal(chip.attributes.has('aria-haspopup'), false, "a browser goes to its server's sign-in page")
  assert.equal(item.attributes.has('aria-haspopup'), false)

  const restore = installShell()
  try {
    drawAccountControls(doc, { state: 'signed-out' })
    assert.equal(chip.attributes.get('aria-haspopup'), 'dialog', 'a shell opens the Portal sign-in')
    assert.equal(item.attributes.get('aria-haspopup'), 'dialog')
  } finally {
    restore()
  }
})

test("a name with markup in it is drawn as text: the item's state is textContent, the chip's words are attributes", () => {
  const { doc, chip, item } = fakeDocument()
  const name = '<img src=x onerror=alert(1)>'
  drawAccountControls(doc, { state: 'signed-in', account: name })
  assert.equal(item.state.textContent, name)
  assert.equal(chip.attributes.get('aria-label'), `Companion Account: Signed in as ${name}.`)
  const source = readFileSync(join(ROOT, 'src/ui/account-chip.ts'), 'utf8')
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/)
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
    assert.deepEqual(await readAccountState(whoamiRoute(404).fetchFn), { state: 'hidden' }, 'sign-in off there')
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
  assert.equal(chipLabel(chip), 'Companion Account: Not signed in.')
  assert.deepEqual(itemText(chip), { label: 'Account: Not signed in.', state: 'Sign in' })
})

test('the server in use refuses the Portal token: signed out', async () => {
  assert.deepEqual(await shellState(SCAN, session({ scan: SCAN, scanCheck: 'refused' }), 401), { state: 'signed-out' })
})

test("no Scan server was found, and the person signed in at a server itself, which answers: signed in, not 'No server'", async () => {
  const chip = await shellState(OTHER, session({ scan: null }), 200, { name: 'Ada' })
  assert.deepEqual(chip, { state: 'signed-in', account: 'Ada' })
  assert.deepEqual(itemText(chip), { label: 'Account: Signed in as Ada.', state: 'Ada' })
})

test("signed in at the server in use as another account: the chip names that account, as the editor's chip does", async () => {
  const chip = await shellState(SCAN, session({ scan: SCAN, account: 'Ada' }), 200, { name: 'Grace' })
  assert.deepEqual(chip, { state: 'signed-in', account: 'Grace' })
  assert.equal(chipLabel(chip), 'Companion Account: Signed in as Grace.')
})

test("signed out at the server in use with a Portal sign-in held: the screen the chip opens shows that sign-in and offers the server's own", async () => {
  const kept = session({ scan: SCAN })
  const chip = await shellState(OTHER, kept, 401)
  assert.deepEqual(chip, { state: 'signed-out' })
  const restore = installShell()
  try {
    assert.equal(opensAccountScreen(chip), true, 'a shell opens the account screen, not a page')
  } finally {
    restore()
  }
  const step = accountStep(accountScreenOptions(chip), kept)
  assert.ok(step, 'the account screen, not a new code')
  const view = signInView(step, { now: Date.now(), server: OTHER, phone: true })
  const words = view.parts.map((part) => part.text)
  assert.equal(words[0], 'Signed in as Ada.')
  assert.ok(words.includes('This device now talks to other-scan.example.org, which does not get this sign-in.'), words.join(' | '))
  assert.ok(view.actions.includes('server-sign-in'), 'Sign in at <host> instead')
  assert.ok(view.actions.includes('sign-out'))
})

// ── A click ───────────────────────────────────────────────────────────────────────────────────────────────────────────

test("in a browser, a click while signed out goes to the server's sign-in page, and a new server is asked again", async () => {
  const listeners = new Map<string, () => void>()
  const clicks = new Map<string, () => void>()
  const assigned: string[] = []
  const chip = { ...fakeControl(false), addEventListener: (type: string, run: () => void) => { if (type === 'click') clicks.set(ACCOUNT_CHIP_ID, run) } }
  const item = { ...fakeControl(true), addEventListener: (type: string, run: () => void) => { if (type === 'click') clicks.set(ACCOUNT_ITEM_ID, run) } }
  const doc = {
    getElementById: (id: string) => (id === ACCOUNT_CHIP_ID ? chip : id === ACCOUNT_ITEM_ID ? item : null),
    defaultView: { location: { assign: (url: string) => { assigned.push(url) } } },
  }
  let status = 401
  const restores = [
    stubGlobal('fetch', async () => new Response('{}', { status })),
    stubGlobal('addEventListener', (type: string, run: () => void) => { listeners.set(type, run) }),
  ]
  try {
    mountAccountControls(doc as unknown as Document)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(chip.dataset['state'], 'signed-out')
    assert.equal(chip.hidden, false)
    clicks.get(ACCOUNT_CHIP_ID)?.()
    clicks.get(ACCOUNT_ITEM_ID)?.()
    assert.deepEqual(assigned, [SIGN_IN_HREF, SIGN_IN_HREF], 'the same page as the first-run Sign-in row')

    // Sign-in turned off: both go away, as the editor removes its chip.
    status = 404
    listeners.get(SCAN_SERVER_CHANGE_EVENT)?.()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(chip.hidden, true)
    assert.equal(item.hidden, true)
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

test('the chip is on the start screen, hidden until a state is read, and shows no words of its own', () => {
  const startScreen = html.indexOf('<div id="start-screen"')
  const chipAt = html.indexOf(`id="${ACCOUNT_CHIP_ID}"`)
  assert.ok(startScreen !== -1 && chipAt > startScreen, 'inside #start-screen')
  const chip = element(ACCOUNT_CHIP_ID, 'button')
  assert.match(chip, /^<button id="start-account-chip" type="button" hidden /, 'hidden until drawn, so a page with nothing to sign in to never shows it')
  assert.match(chip, /aria-label="Companion Account"/)
  // The start screen's words are counted (tests/unit/node/startup_word_budget.test.ts): an icon adds none.
  const visible = chip.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim()
  assert.equal(visible, '', 'no visible words')
  assert.match(css, /\.page-scan #start-account-chip\[hidden\] \{ display: none; \}/, 'hidden beats its display: flex')
})

test('More holds Account, with its state under its caption, and Help', () => {
  const rail = html.slice(html.indexOf('<div id="scanner-action-rail"'))
  const account = element(ACCOUNT_ITEM_ID, 'button')
  assert.ok(rail.includes(`id="${ACCOUNT_ITEM_ID}"`), 'in the More sheet')
  assert.match(account, /^<button id="account-rail-btn" type="button" hidden /)
  assert.doesNotMatch(account, /aria-haspopup/, 'drawn with the state: a browser that is not signed in goes to a page')
  assert.match(account, /<span class="rail-caption" aria-hidden="true">Account<\/span>/)
  assert.match(account, /<span class="rail-state" aria-hidden="true"><\/span>/)
  const help = element('help-rail-btn', 'button')
  assert.ok(rail.includes('id="help-rail-btn"'))
  assert.match(help, /<span class="rail-caption" aria-hidden="true">Help<\/span>/)
  assert.doesNotMatch(help, / hidden /, 'Help is there on every page')
})

test('the scanner wires both before the boot can give up, and reads the account again after a sign-in anywhere', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  const mounted = main.indexOf('mountAccountControls()')
  assert.ok(mounted !== -1 && mounted < main.indexOf('if (!window.isSecureContext) {'), 'before the insecure-context return')
  assert.match(main, /document\.getElementById\('help-rail-btn'\)\?\.addEventListener\('click', \(\) => \{ openHelp\('scanner'\) \}\)/)
  const wire = main.slice(main.indexOf('\nfunction wireOnboarding('), main.indexOf('\nfunction runOnboarding('))
  // Five: the shell sign-in's return, a resumed Portal sign-in, the overlay closing when the boot opened it or the help
  // button did (a sign-in on its second step) and the first run ending (a sign-in on its own page).
  assert.equal(wire.split('refreshAccountControls()').length - 1, 5)
})
