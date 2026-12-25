/**
 * The words of the Companion Account screen (src/ui/portal-sign-in-dialog.ts): the code screen as the 2026-12-04 sign-in
 * plan lays it out on a device, what a finished sign-in found, who is signed in, and how a sign-out went. signInView()
 * is all the screen says; the dialog only draws it. Every token here is made up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/portal_sign_in_view.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { CodeProblem, DeviceCode, GrantStatus, SignInResult } from '../../../src/shared/portal-device-sign-in.ts'
import type { PortalSession } from '../../../src/shared/portal-session.ts'
import {
  finishShellSignIn,
  SHELL_EIGHTHWALL_RETURN_PREFIX,
  SHELL_RETURN_PREFIX,
  SHELL_WEBXR_RETURN_PREFIX,
} from '../../../src/shared/shell-sign-in.ts'
import { SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'
import {
  actionText,
  approvalAddress,
  countdownText,
  openPortalSignIn,
  openSignOutResult,
  resumePortalSignIn,
  signInView,
  type SignInStep,
  type SignInView,
  type ViewContext,
} from '../../../src/ui/portal-sign-in-dialog.ts'

const NOW = 1_700_000_000_000
const PORTAL = 'https://portal.example.org'
const SCAN = 'https://scan.example.org'

const CODE: DeviceCode = {
  portal: PORTAL,
  deviceCode: 'device-code-secret',
  userCode: 'WDJBMJHT',
  verificationUri: `${PORTAL}/device`,
  verificationUriComplete: `${PORTAL}/device?user_code=WDJBMJHT`,
  expiresAt: NOW + 300_000,
  interval: 5,
}

const SESSION: PortalSession = {
  portal: PORTAL,
  accessToken: 'access-token-secret',
  refreshToken: 'refresh-token-secret',
  expiresAt: NOW + 3_600_000,
  device: 'urn:ci:device:hub-1',
  scan: SCAN,
  account: 'Ada',
  scanName: 'Studio Hub',
  memoryName: 'Studio Hub',
}

const FOUND: SignInResult = {
  kept: true,
  account: 'Ada',
  scan: { origin: SCAN, name: 'Studio Hub', check: 'accepted' },
  scanProblem: null,
  memory: 'Studio Hub',
}

/** A phone app talking to a server the person typed in. */
const PHONE: ViewContext = { now: NOW, server: 'https://typed.example.org', phone: true }
/** The desktop app, talking to the same. */
const DESKTOP: ViewContext = { now: NOW, server: 'https://typed.example.org', phone: false }
/** A phone app, or a browser, with no server set. */
const NOWHERE: ViewContext = { now: NOW, server: '', phone: true }
/** A phone app talking to the server the sign-in found. */
const FOUND_HERE: ViewContext = { now: NOW, server: SCAN, phone: true }

const lines = (view: SignInView) => view.parts.map((part) => `${part.kind}: ${part.text}`)
const buttons = (view: SignInView, context: ViewContext) => view.actions.map((action) => actionText(action, context))

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

// ── The code ──────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a phone shows the code first and largest, then where to enter it and for how long, with Open sign-in page and Copy code', () => {
  const view = signInView({ step: 'code', code: CODE, status: 'waiting' }, PHONE)
  assert.deepEqual(lines(view), [
    'code: WDJB-MJHT',
    'text: Open the sign-in page to approve it, or enter it on another device at',
    'address: portal.example.org/device',
    'countdown: Expires in 5:00',
    'status: Waiting for approval…',
  ])
  assert.deepEqual(buttons(view, PHONE), ['Open sign-in page', 'Copy code', 'New code', 'Sign in at typed.example.org instead', 'Cancel'])
  assert.equal(view.parts.some((part) => part.kind === 'qr'), false, 'a phone cannot read a QR code on its own screen')
  assert.deepEqual(signInView({ step: 'code', code: CODE, status: 'waiting' }, NOWHERE).actions, ['open', 'copy', 'new-code', 'cancel'])
})

test('the desktop app also draws a QR code of the approval page with the code in it, for a phone to read off the screen', () => {
  const view = signInView({ step: 'code', code: CODE, status: 'waiting' }, DESKTOP)
  assert.equal(view.parts[0]?.kind, 'code')
  assert.equal(view.parts[1]?.text, 'Open the sign-in page in your browser to approve it, or enter it on another device at')
  assert.deepEqual(view.parts.find((part) => part.kind === 'qr'), {
    kind: 'qr',
    text: 'Or scan this with your phone.',
    value: `${PORTAL}/device?user_code=WDJBMJHT`,
  })
  assert.deepEqual(view.actions, ['open', 'copy', 'new-code', 'server-sign-in', 'cancel'])
})

test('the approval address is shown as it is typed: host and path, without the scheme', () => {
  assert.equal(approvalAddress(CODE), 'portal.example.org/device')
  assert.equal(approvalAddress({ ...CODE, verificationUri: 'https://portal.example.org:8443/' }), 'portal.example.org:8443')
})

test('the countdown reads minutes and seconds, and a code whose time is up has run out on screen before the Portal says so', () => {
  assert.equal(countdownText(NOW + 300_000, NOW), 'Expires in 5:00')
  assert.equal(countdownText(NOW + 59_001, NOW), 'Expires in 1:00')
  assert.equal(countdownText(NOW + 9_000, NOW), 'Expires in 0:09')
  assert.equal(countdownText(NOW, NOW), 'This code has run out.')
  const view = signInView({ step: 'code', code: CODE, status: 'waiting' }, { ...PHONE, now: CODE.expiresAt })
  assert.deepEqual(lines(view), ['status: This code has run out. Get a new code to try again.'])
  assert.deepEqual(view.actions, ['new-code', 'server-sign-in', 'cancel'])
})

test("a code that ended says why and offers a new one, and the typed server's own sign-in", () => {
  const ended = (status: GrantStatus, why?: 'invalid-grant' | 'spent' | 'refused') =>
    signInView({ step: 'code', code: CODE, status, ...(why ? { why } : {}) }, PHONE)
  assert.deepEqual(lines(ended('denied')), ['status: The sign-in was declined. Get a new code to try again.'])
  assert.deepEqual(lines(ended('expired')), ['status: This code has run out. Get a new code to try again.'])
  assert.deepEqual(lines(ended('start-over', 'invalid-grant')), ['status: The Portal no longer takes this code. Get a new code to try again.'])
  assert.deepEqual(lines(ended('start-over', 'spent')), ['status: The Portal approved the sign-in but could not finish it. Get a new code to try again.'])
  assert.deepEqual(lines(ended('start-over')), ['status: The Portal refused this code. Get a new code to try again.'])
  assert.equal(ended('denied').parts[0]?.tone, 'bad')
  assert.deepEqual(buttons(ended('denied'), PHONE), ['New code', 'Sign in at typed.example.org instead', 'Cancel'])
  assert.deepEqual(signInView({ step: 'code', code: CODE, status: 'denied' }, NOWHERE).actions, ['new-code', 'cancel'], 'no server, no server sign-in')
  assert.deepEqual(signInView({ step: 'code', code: CODE, status: 'cancelled' }, PHONE), { parts: [], actions: [] })
})

test('asking for a code names the Portal, and a refused or failed request says what happened', () => {
  assert.deepEqual(lines(signInView({ step: 'asking', portal: PORTAL }, PHONE)), ['status: Asking portal.example.org for a code…'])
  assert.deepEqual(signInView({ step: 'asking', portal: PORTAL }, PHONE).actions, ['cancel'])
  const problem = (problem: CodeProblem) => lines(signInView({ step: 'problem', problem, portal: PORTAL }, PHONE))
  assert.deepEqual(problem('unreachable'), ["status: Can't reach the Portal at portal.example.org. Check the network and try again."])
  assert.deepEqual(problem('too-many'), ['status: Too many codes were asked for from this network. Try again in a few minutes.'])
  assert.deepEqual(problem('unknown-client'), ['status: The Portal at portal.example.org does not know this app.'])
  assert.deepEqual(problem('refused'), ['status: The Portal at portal.example.org refused to give a code.'])
  assert.deepEqual(problem('bad-reply'), ['status: The Portal at portal.example.org sent a code this app cannot use.'])
  const view = signInView({ step: 'problem', problem: 'unreachable', portal: PORTAL }, PHONE)
  assert.deepEqual(buttons(view, PHONE), ['Try again', 'Sign in at typed.example.org instead', 'Cancel'])
})

// ── Signed in ─────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a finished sign-in says who it is, and which Scan server and Memory it found', () => {
  assert.deepEqual(lines(signInView({ step: 'finding' }, PHONE)), ['status: Approved. Finding your Scan server and Memory…'])
  const view = signInView({ step: 'done', result: FOUND }, FOUND_HERE)
  assert.deepEqual(lines(view), ['status: Signed in as Ada.', 'text: Scan server: Studio Hub (scan.example.org).', 'text: Memory: Studio Hub.'])
  assert.deepEqual(buttons(view, FOUND_HERE), ['Done', 'Sign out'])
  const said = (check: NonNullable<SignInResult['scan']>['check']) =>
    signInView({ step: 'done', result: { ...FOUND, scan: { origin: SCAN, name: 'Studio Hub', check } } }, FOUND_HERE)
  assert.equal(said('not-allowed').parts[1]?.text, 'Scan server: Studio Hub (scan.example.org). It does not let this account in.')
  const refused = said('refused')
  assert.equal(
    refused.parts[1]?.text,
    'Scan server: Studio Hub (scan.example.org). It does not take this sign-in yet, and may need an update. You can sign in there directly.',
  )
  assert.deepEqual(buttons(refused, FOUND_HERE), ['Done', 'Sign in at scan.example.org instead', 'Sign out'])
})

test('sign-in off is said only of the server in use, once it is known that no login stands in front of it', () => {
  const scan = { origin: SCAN, name: 'Studio Hub', check: 'open' } as const
  const said = (context: ViewContext) => [
    signInView({ step: 'done', result: { ...FOUND, scan } }, context).parts[1]?.text,
    signInView({ step: 'account', account: 'Ada', session: { ...SESSION, scanCheck: 'open' } }, context).parts[2]?.text,
  ]
  const server = 'Scan server: Studio Hub (scan.example.org).'
  assert.deepEqual(said({ ...FOUND_HERE, others: { pair: false, server: true } }), [`${server} It has sign-in off.`, `${server} It has sign-in off.`])
  // A login in front, as a Companion Hub's, no answer yet, and a server that this device does not talk to.
  const kept = [{ ...FOUND_HERE, others: { pair: false, server: false } }, FOUND_HERE, { ...PHONE, others: { pair: false, server: true } }]
  for (const context of kept) assert.deepEqual(said(context), [server, server])
})

test('a sign-in that found no Scan server says why, and the server typed in stays', () => {
  const none = signInView({ step: 'done', result: { ...FOUND, scan: null, scanProblem: 'none-listed', memory: null } }, PHONE)
  assert.deepEqual(lines(none), ['status: Signed in as Ada.', 'text: No Scan server on your account yet. This device stays with typed.example.org.'])
  assert.deepEqual(none.actions, ['done', 'server-sign-in', 'sign-out'])
  const say = (scanProblem: NonNullable<SignInResult['scanProblem']>, context: ViewContext) =>
    lines(signInView({ step: 'done', result: { ...FOUND, scan: null, scanProblem, memory: null } }, context))[1]
  assert.equal(say('lookup-failed', NOWHERE), "text: The Portal could not be asked for your servers. Add your Scan server's address instead.")
  assert.equal(say('no-answer', PHONE), 'text: Your Scan server is listed, but it did not answer from here. This device stays with typed.example.org.')
  assert.equal(say('no-device', PHONE), 'text: No Hub was picked when the sign-in was approved, so no Scan server was looked for. This device stays with typed.example.org.')
  // A Scan server listed only where this device cannot reach it is not "none on your account".
  assert.equal(say('unusable', PHONE), 'text: Your Scan server is listed, but at an address this device cannot use. This device stays with typed.example.org.')
  assert.equal(say('not-kept', NOWHERE), "text: Your Scan server was found, but this device could not keep it. Add your Scan server's address instead.")
  const lost = signInView({ step: 'done', result: { kept: false, account: 'Ada', scan: null, scanProblem: null, memory: null } }, PHONE)
  assert.deepEqual(lines(lost), ['status: This device could not keep the sign-in, so it was ended. Try again.'])
  assert.deepEqual(lost.actions, ['try-again', 'done'])
})

test('the account screen says who is signed in, through which Portal, and which server gets the sign-in, with Sign out', () => {
  const view = signInView({ step: 'account', account: 'Ada', session: SESSION }, FOUND_HERE)
  assert.deepEqual(lines(view), [
    'status: Signed in as Ada.',
    'text: Through the Companion Portal at portal.example.org.',
    'text: Scan server: Studio Hub (scan.example.org).',
    'text: Memory: Studio Hub.',
  ])
  assert.deepEqual(buttons(view, FOUND_HERE), ['Done', 'Sign out'])

  // The Portal sign-in goes to the server it found, so the server this device now talks to keeps its own sign-in, without
  // a sign-out first.
  const moved = signInView({ step: 'account', account: 'Ada', session: SESSION }, PHONE)
  assert.equal(lines(moved).at(-1), 'text: This device now talks to typed.example.org, which does not get this sign-in.')
  assert.deepEqual(buttons(moved, PHONE), ['Done', 'Sign in at typed.example.org instead', 'Sign out'])

  // No server found: a server typed in afterwards keeps its own sign-in, as the finished sign-in offered it.
  const unfound = signInView({ step: 'account', account: 'Ada', session: { ...SESSION, scan: null } }, PHONE)
  assert.ok(lines(unfound).includes('text: No Scan server was found for this sign-in.'))
  assert.deepEqual(buttons(unfound, PHONE), ['Done', 'Look again', 'Sign in at typed.example.org instead', 'Sign out'])
  assert.deepEqual(signInView({ step: 'account', account: 'Ada', session: { ...SESSION, scan: null } }, NOWHERE).actions, ['done', 'look-again', 'sign-out'])
  // Look again that still finds none says so, and keeps the server's own sign-in in reach.
  const lookedAgain = signInView({
    step: 'account',
    account: 'Ada',
    session: { ...SESSION, scan: null },
    found: { scan: null, scanProblem: 'lookup-failed', memory: null },
  }, PHONE)
  assert.ok(lines(lookedAgain).includes('text: The Portal could not be asked for your servers. This device stays with typed.example.org.'))
  assert.deepEqual(buttons(lookedAgain, PHONE), ['Done', 'Look again', 'Sign in at typed.example.org instead', 'Sign out'])

  // A server that did not take the token when it was found keeps its own sign-in one tap away, on every visit.
  const refused = signInView({ step: 'account', account: 'Ada', session: { ...SESSION, scanCheck: 'refused' } }, FOUND_HERE)
  assert.equal(
    refused.parts[2]?.text,
    'Scan server: Studio Hub (scan.example.org). It does not take this sign-in yet, and may need an update. You can sign in there directly.',
  )
  assert.deepEqual(buttons(refused, FOUND_HERE), ['Done', 'Sign in at scan.example.org instead', 'Sign out'])
  assert.deepEqual(signInView({ step: 'account', account: 'Ada', session: { ...SESSION, scanCheck: 'accepted' } }, FOUND_HERE).actions, ['done', 'sign-out'])

  // A browser, or a shell signed in through its server's own sign-in: who, and Sign out.
  const browser = signInView({ step: 'account', account: 'ada@example.org', session: null }, { now: NOW, server: '', phone: false })
  assert.deepEqual(lines(browser), ['status: Signed in as ada@example.org.'])
  assert.deepEqual(browser.actions, ['done', 'sign-out'])
  const ownSession = signInView({ step: 'account', account: 'Ada', session: null }, PHONE)
  assert.deepEqual(ownSession.actions, ['done', 'sign-out'], 'signed in at the server itself: nothing to offer instead')
})

test("the finished sign-in and the account screen offer the server's own sign-in in the same cases: whenever the Portal sign-in does not serve the server this device talks to", () => {
  const OTHER = 'https://other.example.org'
  const TYPED = 'https://typed.example.org'
  // [the server this device talks to, the Scan server the sign-in found and what it said, whether "Sign in at <host> instead" is offered]
  const cases: Array<[string, { origin: string; check: 'accepted' | 'open' | 'refused' | 'not-allowed' } | null, boolean]> = [
    ['', null, false],
    ['', { origin: SCAN, check: 'refused' }, false],
    [TYPED, null, true],
    [SCAN, { origin: SCAN, check: 'accepted' }, false],
    [SCAN, { origin: SCAN, check: 'open' }, false],
    [SCAN, { origin: SCAN, check: 'not-allowed' }, false],
    [SCAN, { origin: SCAN, check: 'refused' }, true],
    [TYPED, { origin: OTHER, check: 'accepted' }, true],
    [TYPED, { origin: OTHER, check: 'refused' }, true],
  ]
  for (const [server, scan, offered] of cases) {
    const context: ViewContext = { now: NOW, server, phone: true }
    const what = `${server || 'no server'}; ${scan ? `${scan.origin} ${scan.check}` : 'none found'}`
    const result: SignInResult = { ...FOUND, scan: scan ? { ...scan, name: 'Studio Hub' } : null, scanProblem: scan ? null : 'none-listed' }
    const session: PortalSession = scan ? { ...SESSION, scan: scan.origin, scanCheck: scan.check } : { ...SESSION, scan: null }
    const offers = (state: SignInStep) => signInView(state, context).actions.includes('server-sign-in')
    assert.equal(offers({ step: 'done', result }), offered, `the finished sign-in: ${what}`)
    assert.equal(offers({ step: 'account', account: 'Ada', session }), offered, `the account screen later: ${what}`)
    assert.equal(offers({ step: 'account', account: 'Ada', session, found: result }), offered, `the account screen after Look again: ${what}`)
  }
})

// ── Signed out ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a sign-out says it is done on this device, and says so when the Portal or the server could not be told', () => {
  const told = signInView({ step: 'signed-out', result: { portalTold: true, serverTold: true, forgotten: true } }, PHONE)
  assert.deepEqual(lines(told), ['status: Signed out on this device.'])
  assert.deepEqual(told.actions, ['done'])
  const untold = signInView({ step: 'signed-out', result: { portalTold: false, serverTold: false, forgotten: true } }, PHONE)
  assert.deepEqual(lines(untold), [
    'status: Signed out on this device.',
    "text: The Scan server could not be told, so this device's sign-in still works there until it runs out.",
    'text: The Portal could not be told. The sign-in ends there within a week, or end it now under User settings, Devices, on the Portal.',
  ])
  assert.deepEqual(untold.actions, ['done'])
  // A browser's session is the server's cookie, so a server that was not reached leaves it signed in.
  const browser = signInView({ step: 'signed-out', result: { portalTold: null, serverTold: false, forgotten: false } }, NOWHERE)
  assert.deepEqual(lines(browser), ['status: The Scan server could not be reached, so this browser is still signed in. Try again.'])
  assert.deepEqual(browser.actions, ['sign-out', 'done'])

  // A sign-out that went as it should needs no dialog of its own (the row it came from redraws).
  const page = {} as Document
  assert.equal(openSignOutResult({ portalTold: true, serverTold: true, forgotten: true }, page), null)
  assert.equal(openSignOutResult({ portalTold: null, serverTold: true, forgotten: false }, page), null)
  assert.equal(openSignOutResult({ portalTold: null, serverTold: null, forgotten: true }, page), null)
})

// ── Never on screen ───────────────────────────────────────────────────────────────────────────────────────────────────

test('no word on any screen is the device code or a token', () => {
  const states: SignInStep[] = [
    { step: 'asking', portal: PORTAL },
    ...(['waiting', 'denied', 'expired', 'start-over'] as const).map((status): SignInStep => ({ step: 'code', code: CODE, status })),
    { step: 'finding' },
    { step: 'done', result: FOUND },
    { step: 'account', account: 'Ada', session: SESSION },
    { step: 'account', account: 'Ada', session: SESSION, found: FOUND },
    { step: 'signed-out', result: { portalTold: false, serverTold: false, forgotten: true } },
  ]
  for (const context of [PHONE, DESKTOP]) {
    for (const state of states) {
      const view = signInView(state, context)
      const words = [...view.parts.flatMap((part) => [part.text, part.value ?? '']), ...view.actions.map((action) => actionText(action, context))]
      for (const secret of ['device-code-secret', 'access-token-secret', 'refresh-token-secret']) {
        assert.equal(words.some((word) => word.includes(secret)), false, `${state.step}: ${secret}`)
      }
    }
  }
})

// ── Coming back ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('a page opens the code screen again only in a shell, and only for a code that is still good', () => {
  assert.equal(resumePortalSignIn(), false, 'a browser page has no code sign-in')
  const items = new Map<string, string>()
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => { items.set(key, value) },
      removeItem: (key: string) => { items.delete(key) },
    }),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
  ]
  try {
    assert.equal(resumePortalSignIn(), false, 'no code kept')
    items.set('companion-scan-portal-sign-in', JSON.stringify({ ...CODE, expiresAt: Date.now() - 1 }))
    assert.equal(resumePortalSignIn(), false, 'a code that has run out')
    assert.equal(items.has('companion-scan-portal-sign-in'), false, 'and it is forgotten')
  } finally {
    restores.forEach((put) => put())
  }
})

// ── The server's own sign-in ──────────────────────────────────────────────────────────────────────────────────────────
// "Sign in at <host> instead" is the Scan server's sign-in (src/shared/shell-sign-in.ts), and each Android build is sent
// back to on its own scheme. The screen must reach it as the build it is in, not as the Play Store app.

/** Enough of an element for the dialog to open, draw its screen, take a click and close. */
class FakeElement {
  readonly tagName: string
  id = ''
  className = ''
  type = ''
  textContent = ''
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string> = {}
  readonly classList = { add: (name: string) => { this.className = `${this.className} ${name}`.trim() } }
  children: FakeElement[] = []
  parent: FakeElement | null = null
  ownerDocument: unknown = null
  private readonly listeners = new Map<string, Array<() => void>>()
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  get isConnected(): boolean { return this.parent !== null }
  setAttribute(): void {}
  addEventListener(type: string, run: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]) }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') continue
      node.parent = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = []
    this.append(...nodes)
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  querySelector(): null { return null }
  showModal(): void {}
  close(): void { this.listeners.get('close')?.forEach((run) => run()) }
  click(): void { this.listeners.get('click')?.forEach((run) => run()) }
  all(): FakeElement[] { return this.children.flatMap((child) => [child, ...child.all()]) }
}

/** A page whose <head> names the runtime a build forces, as vite.config.ts writes it (null for none). */
function fakePage(runtime: string | null) {
  const body = new FakeElement('body')
  const doc = {
    body,
    fullscreenElement: null,
    visibilityState: 'visible',
    createElement: (tag: string) => Object.assign(new FakeElement(tag), { ownerDocument: doc }),
    querySelector: (selector: string) => (runtime && selector === 'meta[name="scan-ar-runtime"]' ? { getAttribute: () => runtime } : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  return doc
}

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(done(), what)
}

test("Sign in at <host> instead opens the server's sign-in as the build it is in, and only that build's scheme finishes it", async () => {
  const builds = [
    [null, '1', SHELL_RETURN_PREFIX, SHELL_EIGHTHWALL_RETURN_PREFIX],
    ['8thwall', '8thwall', SHELL_EIGHTHWALL_RETURN_PREFIX, SHELL_RETURN_PREFIX],
    ['webxr', 'webxr', SHELL_WEBXR_RETURN_PREFIX, SHELL_RETURN_PREFIX],
  ] as const
  const code = 'A'.repeat(43)
  for (const [runtime, shell, own, other] of builds) {
    const items = new Map<string, string>([[SCAN_SERVER_KEY, SCAN]])
    const opened: string[] = []
    const doc = fakePage(runtime)
    const restores = [
      stubGlobal('localStorage', {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => { items.set(key, value) },
        removeItem: (key: string) => { items.delete(key) },
      }),
      stubGlobal('Capacitor', {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { Browser: { open: async ({ url }: { url: string }) => { opened.push(url) }, close: async () => {} } },
      }),
      stubGlobal('document', doc),
      // The Portal gives no code, so the screen says so, and offers the server's own sign-in.
      stubGlobal('fetch', async (input: string | URL | Request) => (
        String(input) === `${SCAN}/authenticate/shell/exchange` ? Response.json({ token: 'made-up-session' }) : new Response('', { status: 503 })
      )),
    ]
    try {
      const dialog = openPortalSignIn({ doc: doc as unknown as Document }) as unknown as FakeElement
      const offer = () => dialog.all().find((element) => element.dataset['action'] === 'server-sign-in')
      await until(() => offer() !== undefined, "the server's own sign-in is offered")
      assert.equal(offer()!.textContent, 'Sign in at scan.example.org instead')
      offer()!.click()
      await until(() => opened.length === 1 && !dialog.isConnected, 'the browser opens and the screen closes')
      const url = new URL(opened[0]!)
      assert.equal(`${url.origin}${url.pathname}`, `${SCAN}/authenticate/oidc`)
      assert.equal(url.searchParams.get('shell'), shell)
      const returned = `?code=${code}&state=${url.searchParams.get('state')}`
      assert.equal(await finishShellSignIn(`${other}${returned}`), null, "another app's return is not this one's")
      assert.equal(await finishShellSignIn(`${own}${returned}`), true)
    } finally {
      restores.forEach((put) => put())
    }
  }
})
