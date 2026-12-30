/**
 * The Companion Account screen: the Portal sign-in with a code in the phone apps and the desktop app
 * (src/shared/portal-device-sign-in.ts), and, on every target, who is signed in, with Sign out (src/shared/sign-out.ts).
 *
 * The code screen is laid out as the 2026-12-04 sign-in plan asks of a device: the code is the largest text, then the
 * Portal's /device address and a countdown, then the buttons. A phone cannot read a QR code drawn on its own screen, so
 * the phone apps offer "Open sign-in page", which opens the approval page in the system browser with the code filled
 * in, and "Copy code". The desktop app opens the page in the default browser, and also draws a QR code of it, which a
 * phone can read from a computer's screen. The device code and the tokens are never drawn. A server the person typed
 * keeps "Sign in at <host> instead", the server's own sign-in.
 *
 * The words come from signInView(), which the tests read (tests/unit/node/portal_sign_in_view.test.ts); the DOM here
 * only draws them, with textContent. The screen is a dialog because the first-run rows are word-budgeted
 * (tests/unit/node/startup_word_budget.test.ts).
 */
import { apiBase, isCapacitorShell, isNativeShell, parseServerAddress, type ServerAddressProblem } from '../shared/api-base.ts'
import {
  completeSignIn,
  DEFAULT_PORTAL_URL,
  DeviceGrant,
  formatUserCode,
  lookAgain,
  pendingCode,
  portalAddress,
  requestDeviceCode,
  savedPortalAddress,
  savePortalAddress,
  type CodeProblem,
  type DeviceCode,
  type FoundServers,
  type GrantStatus,
  type SignInResult,
} from '../shared/portal-device-sign-in.ts'
import { loadPortalSession, portalSession, portalSessionLost, type PortalSession, type TokenPair } from '../shared/portal-session.ts'
import { beginShellSignIn, closeBrowserSheet, systemBrowser } from '../shared/shell-sign-in.ts'
import { signOut, type SignOutResult } from '../shared/sign-out.ts'
import { isGuestLink, pairingEnabled, pairLink, scanPairButton } from './pair-entry.ts'
import { otherSignIns, type OtherSignIns } from './scan-pair.ts'
import { openShellDialog } from './shell-dialog.ts'

/** Where the screen is. */
export type SignInStep =
  | { step: 'asking'; portal: string }
  | { step: 'code'; code: DeviceCode; status: GrantStatus; why?: 'invalid-grant' | 'spent' | 'refused' | null; note?: string }
  | { step: 'finding' }
  | { step: 'done'; result: SignInResult }
  | { step: 'problem'; problem: CodeProblem; portal: string }
  | { step: 'account'; account: string | null; session: PortalSession | null; found?: FoundServers | null; note?: string }
  | { step: 'signed-out'; result: SignOutResult }

export type SignInAction = 'open' | 'copy' | 'new-code' | 'cancel' | 'done' | 'sign-out' | 'try-again' | 'look-again' | 'server-sign-in'

/** One line of the screen. `code` is the largest text, `address` the second. A `qr` part is drawn as a QR code of `value`, with `text` as its caption. */
export interface ViewPart {
  kind: 'text' | 'code' | 'address' | 'countdown' | 'status' | 'qr'
  text: string
  tone?: 'good' | 'bad'
  value?: string
}

/** What the screen shows: its lines in order, then its buttons, the first of them the main one. */
export interface SignInView {
  parts: ViewPart[]
  actions: SignInAction[]
}

export interface ViewContext {
  now: number
  /** The Scan server this device talks to, an origin, or ''. */
  server: string
  /** A phone app, where the approval page opens in the browser sheet over the app, and a QR code on its own screen helps nobody. */
  phone: boolean
  /** The sign-in this device kept was lost (portal-session.ts, portalSessionLost), so the screen asks for a new one. */
  lost?: boolean
  /** What else signs in at that server (./scan-pair.ts), once it has said. */
  others?: OtherSignIns | null
}

/** What the screen says above a new code when the sign-in this device kept was lost. */
export const LOST_SIGN_IN_TEXT = 'This device lost its sign-in. Sign in again.'

/** The line that asks for a new sign-in, when the kept one was lost. */
function lostParts(context: ViewContext): ViewPart[] {
  return context.lost ? [{ kind: 'text', text: LOST_SIGN_IN_TEXT }] : []
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/** "Expires in 4:59", until the code has run out. */
export function countdownText(expiresAt: number, now: number): string {
  const left = Math.ceil((expiresAt - now) / 1000)
  if (left <= 0) return 'This code has run out.'
  return `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}

/** The approval page as the person types it on another device: the host and path, without the scheme. */
export function approvalAddress(code: DeviceCode): string {
  try {
    const url = new URL(code.verificationUri)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return code.verificationUri
  }
}

export const CODE_PROBLEM_TEXT: Record<CodeProblem, (portal: string) => string> = {
  'unreachable': (portal) => `Can't reach the Portal at ${portal}. Check the network and try again.`,
  'unknown-client': (portal) => `The Portal at ${portal} does not know this app.`,
  'too-many': () => 'Too many codes were asked for from this network. Try again in a few minutes.',
  'refused': (portal) => `The Portal at ${portal} refused to give a code.`,
  'bad-reply': (portal) => `The Portal at ${portal} sent a code this app cannot use.`,
}

export const ENDED_TEXT: Record<'denied' | 'expired' | 'invalid-grant' | 'spent' | 'refused', string> = {
  'denied': 'The sign-in was declined. Get a new code to try again.',
  'expired': 'This code has run out. Get a new code to try again.',
  'invalid-grant': 'The Portal no longer takes this code. Get a new code to try again.',
  'spent': 'The Portal approved the sign-in but could not finish it. Get a new code to try again.',
  'refused': 'The Portal refused this code. Get a new code to try again.',
}

export const SCAN_PROBLEM_TEXT: Record<NonNullable<FoundServers['scanProblem']>, string> = {
  'no-device': 'No Hub was picked when the sign-in was approved, so no Scan server was looked for.',
  'lookup-failed': 'The Portal could not be asked for your servers.',
  'none-listed': 'No Scan server on your account yet.',
  // Only on the computer it runs on (a phone), or at a plain http address other than http://localhost (the desktop app).
  'unusable': 'Your Scan server is listed, but at an address this device cannot use.',
  'no-answer': 'Your Scan server is listed, but it did not answer from here.',
  'not-kept': 'Your Scan server was found, but this device could not keep it.',
}

export const SCAN_CHECK_TEXT: Record<NonNullable<FoundServers['scan']>['check'], string> = {
  'accepted': '',
  'open': ' It has sign-in off.',
  'refused': ' It does not take this sign-in yet, and may need an update. You can sign in there directly.',
  // whoami's 403 names no reason: the account's email, the allowlist, or the app (server/portal_auth.ts).
  'not-allowed': ' It does not let this account in.',
}

/**
 * Whether the screen offers "Sign in at <host> instead", the server's own sign-in: with a server set, whenever the
 * Portal sign-in does not serve it. That is when the sign-in found no Scan server, found another one than the server
 * this device talks to, or found one that does not take its token yet (`refused`). The finished sign-in and the account
 * screen ask this one question, so they offer the same, and a server typed in keeps its own sign-in without a sign-out.
 */
function offersServerSignIn(context: ViewContext, scan: { origin: string; check?: string | undefined } | null): boolean {
  return canServerSignIn(context) && (scan === null || scan.origin !== context.server || scan.check === 'refused')
}

const canServerSignIn = ({ server, others }: ViewContext): boolean => server !== '' && others?.server !== false

/**
 * What the Scan server at `origin` said to the sign-in. One with sign-in off may have a login in front of it that took the
 * account, as a Companion Hub's does, so that is said only of the server in use, once it is known to have none.
 */
function checkText(origin: string, check: keyof typeof SCAN_CHECK_TEXT, { server, others }: ViewContext): string {
  return check === 'open' && !(origin === server && others?.server) ? '' : SCAN_CHECK_TEXT[check]
}

/** What the Portal found, and what it means for the server this device talks to. */
function serverParts(found: FoundServers, context: ViewContext): ViewPart[] {
  const { server } = context
  const parts: ViewPart[] = []
  if (found.scan) {
    const { name, origin, check } = found.scan
    parts.push({ kind: 'text', text: `Scan server: ${name} (${hostOf(origin)}).${checkText(origin, check, context)}` })
  } else {
    const stays = server ? ` This device stays with ${hostOf(server)}.` : ' Add your Scan server\'s address instead.'
    parts.push({ kind: 'text', text: `${SCAN_PROBLEM_TEXT[found.scanProblem ?? 'none-listed']}${stays}` })
  }
  if (found.memory) parts.push({ kind: 'text', text: `Memory: ${found.memory}.` })
  return parts
}

function codeView(state: Extract<SignInStep, { step: 'code' }>, context: ViewContext): SignInView {
  const { code, status } = state
  const ended = status === 'waiting' && context.now >= code.expiresAt ? 'expired' : status
  if (ended === 'waiting') {
    const how = context.phone ? 'Open the sign-in page to approve it' : 'Open the sign-in page in your browser to approve it'
    return {
      parts: [
        ...lostParts(context),
        { kind: 'code', text: formatUserCode(code.userCode) },
        { kind: 'text', text: `${how}, or enter it on another device at` },
        { kind: 'address', text: approvalAddress(code) },
        { kind: 'countdown', text: countdownText(code.expiresAt, context.now) },
        ...(context.phone ? [] : [{ kind: 'qr' as const, text: 'Or scan this with your phone.', value: code.verificationUriComplete }]),
        { kind: 'status', text: state.note ?? 'Waiting for approval…' },
      ],
      // The server's own sign-in stays one tap away: a server typed in never gets the Portal's token.
      actions: ['open', 'copy', 'new-code', ...(canServerSignIn(context) ? ['server-sign-in' as const] : []), 'cancel'],
    }
  }
  if (ended === 'cancelled' || ended === 'approved') return { parts: [], actions: [] }
  const why = ended === 'start-over' ? (state.why ?? 'refused') : ended
  return {
    parts: [{ kind: 'status', text: ENDED_TEXT[why], tone: 'bad' }],
    actions: ['new-code', ...(canServerSignIn(context) ? ['server-sign-in' as const] : []), 'cancel'],
  }
}

/** The account screen's first line. The scanner's account chip says the same (./account-chip.ts). */
export function signedInText(account: string | null): string {
  return account ? `Signed in as ${account}.` : 'Signed in.'
}

/** What the account screen says of a Portal sign-in that found no Scan server. The account chip says it too. */
export const NO_SCAN_SERVER_TEXT = 'No Scan server was found for this sign-in.'

function accountView(state: Extract<SignInStep, { step: 'account' }>, context: ViewContext): SignInView {
  const parts: ViewPart[] = [{ kind: 'status', text: signedInText(state.account), tone: 'good' }]
  const session = state.session
  if (session) {
    parts.push({ kind: 'text', text: `Through the Companion Portal at ${hostOf(session.portal)}.` })
    if (state.found) {
      parts.push(...serverParts(state.found, context))
    } else if (session.scan) {
      const said = session.scanCheck ? checkText(session.scan, session.scanCheck, context) : ''
      parts.push({ kind: 'text', text: `Scan server: ${session.scanName ?? hostOf(session.scan)} (${hostOf(session.scan)}).${said}` })
      if (session.memoryName) parts.push({ kind: 'text', text: `Memory: ${session.memoryName}.` })
    } else {
      parts.push({ kind: 'text', text: NO_SCAN_SERVER_TEXT })
    }
    const scan = state.found ? state.found.scan?.origin ?? null : session.scan
    if (scan && context.server && scan !== context.server) {
      parts.push({ kind: 'text', text: `This device now talks to ${hostOf(context.server)}, which does not get this sign-in.` })
    }
  }
  if (state.note) parts.push({ kind: 'text', text: state.note })
  // The Scan server the Portal sign-in goes to, as last looked up, and what it said to the token.
  const portalScan = state.found ? state.found.scan : session?.scan ? { origin: session.scan, check: session.scanCheck } : null
  const lookAgainToo = session !== null && !portalScan
  // The server this device talks to keeps its own sign-in in reach whenever the Portal sign-in does not serve it: none
  // found, another server found, or one that does not take the token yet, as the finished sign-in offered it.
  const serverToo = session !== null && offersServerSignIn(context, portalScan)
  return {
    parts,
    actions: ['done', ...(lookAgainToo ? ['look-again' as const] : []), ...(serverToo ? ['server-sign-in' as const] : []), 'sign-out'],
  }
}

function signedOutView(result: SignOutResult): SignInView {
  // A browser's session is the server's cookie: until the server answers, the browser is still signed in.
  if (!result.forgotten && result.serverTold === false) {
    return {
      parts: [{ kind: 'status', text: 'The Scan server could not be reached, so this browser is still signed in. Try again.', tone: 'bad' }],
      actions: ['sign-out', 'done'],
    }
  }
  const parts: ViewPart[] = [{ kind: 'status', text: 'Signed out on this device.', tone: 'good' }]
  if (result.deliveryUnconfirmed) {
    parts.push({ kind: 'text', text: 'A background capture may still finish sending. Sign back in to check its receipt.' })
  }
  if (result.serverTold === false) {
    parts.push({ kind: 'text', text: 'The Scan server could not be told, so this device\'s sign-in still works there until it runs out.' })
  }
  if (result.portalTold === false) {
    parts.push({
      kind: 'text',
      text: 'The Portal could not be told. The sign-in ends there within a week, or end it now under User settings, Devices, on the Portal.',
    })
  }
  return { parts, actions: ['done'] }
}

/** The screen's words for `state`. Nothing in them is a device code or a token. */
export function signInView(state: SignInStep, context: ViewContext): SignInView {
  const fallback: SignInAction[] = canServerSignIn(context) ? ['server-sign-in'] : []
  switch (state.step) {
    case 'asking':
      return { parts: [...lostParts(context), { kind: 'status', text: `Asking ${hostOf(state.portal)} for a code…` }], actions: ['cancel'] }
    case 'problem':
      return {
        parts: [{ kind: 'status', text: CODE_PROBLEM_TEXT[state.problem](hostOf(state.portal)), tone: 'bad' }],
        actions: ['try-again', ...fallback, 'cancel'],
      }
    case 'code':
      return codeView(state, context)
    case 'finding':
      return { parts: [{ kind: 'status', text: 'Approved. Finding your Scan server and Memory…', tone: 'good' }], actions: [] }
    case 'done': {
      const { result } = state
      if (!result.kept) {
        return {
          parts: [{ kind: 'status', text: 'This device could not keep the sign-in, so it was ended. Try again.', tone: 'bad' }],
          actions: ['try-again', 'done'],
        }
      }
      const serverToo = offersServerSignIn(context, result.scan) ? fallback : []
      return {
        parts: [{ kind: 'status', text: signedInText(result.account), tone: 'good' }, ...serverParts(result, context)],
        actions: ['done', ...serverToo, 'sign-out'],
      }
    }
    case 'account':
      return accountView(state, context)
    case 'signed-out':
      return signedOutView(state.result)
  }
}

/** A button's words. */
export function actionText(action: SignInAction, context: ViewContext): string {
  switch (action) {
    case 'open': return 'Open sign-in page'
    case 'copy': return 'Copy code'
    case 'new-code': return 'New code'
    case 'cancel': return 'Cancel'
    case 'done': return 'Done'
    case 'sign-out': return 'Sign out'
    case 'try-again': return 'Try again'
    case 'look-again': return 'Look again'
    case 'server-sign-in': return `Sign in at ${hostOf(context.server)} instead`
  }
}

/** Why a typed Portal address was refused. */
const PORTAL_ADDRESS_TEXT: Record<ServerAddressProblem, string> = {
  'empty': 'Enter the Portal\'s address, or use the default.',
  'not-a-url': 'That is not a web address.',
  'not-https': 'Use an https:// address.',
  'has-path': 'Enter the address alone, with nothing after the host name.',
  'has-credentials': 'Leave out the user name and password.',
  'own-origin': 'That is this app\'s own address.',
}

export interface PortalSignInOptions {
  /** Who a browser or a server's own sign-in is signed in as (/authenticate/whoami). Opens the account screen. */
  account?: string | null
  /** Signed in at the server, as whoami answered, though it named nobody: opens the account screen too. */
  signedIn?: boolean
  /** After a sign-in finished, servers were looked for, or the device signed out: redraw what the old session read. */
  onChange?: () => void
  /** After the dialog closed. */
  onClose?: () => void
  doc?: Document
}

/**
 * The account screen the dialog opens on, or null for a new code: whenever the device holds a Portal sign-in, or the
 * opener says it is signed in. It names whom the opener named, else the Portal sign-in.
 */
export function accountStep(
  options: Pick<PortalSignInOptions, 'account' | 'signedIn'>,
  session: PortalSession | null,
): Extract<SignInStep, { step: 'account' }> | null {
  if (!session && !options.account && !options.signedIn) return null
  return { step: 'account', account: options.account || session?.account || null, session }
}

interface ListenerHandle { remove?: () => unknown }

/** The Capacitor plugins that say the app is back in front. A page outside the phone apps has neither. */
interface ReturnPlugins {
  App?: { addListener?: (event: 'appStateChange', listener: (state: { isActive?: boolean }) => void) => Promise<ListenerHandle> | ListenerHandle }
  Browser?: { addListener?: (event: 'browserFinished', listener: () => void) => Promise<ListenerHandle> | ListenerHandle }
}

function returnPlugins(): ReturnPlugins {
  return (globalThis as { Capacitor?: { Plugins?: ReturnPlugins } }).Capacitor?.Plugins ?? {}
}

/** The open screen, so a second way in brings it forward instead of starting another sign-in beside it. */
let active: HTMLDialogElement | null = null

/**
 * Opens the Companion Account screen. Signed in, it says as whom, with Sign out. Otherwise, in a shell, it goes on with
 * the code a page before this one was showing, or asks the Portal for a new one.
 */
export function openPortalSignIn(options: PortalSignInOptions = {}): HTMLDialogElement {
  if (active?.isConnected) return active
  const doc = options.doc ?? document
  const body = doc.createElement('div')
  body.className = 'cs-portal'
  const dialog = openShellDialog('Companion Account', [body], doc)
  active = dialog
  const screen = new SignInScreen(dialog, body, options)
  dialog.addEventListener('close', () => {
    screen.stop()
    if (active === dialog) active = null
    options.onClose?.()
  })
  void screen.begin()
  return dialog
}

/** Opens the screen again when a page before this one was showing a code that is still good. Shells only. */
export function resumePortalSignIn(options: PortalSignInOptions = {}): boolean {
  if (!isNativeShell() || !pendingCode()) return false
  openPortalSignIn(options)
  return true
}

/** Says how a sign-out went, when there is more to say than that it worked: the Portal or the server was not told. */
export function openSignOutResult(result: SignOutResult, doc: Document = document): HTMLDialogElement | null {
  if (result.portalTold !== false && result.serverTold !== false && !result.deliveryUnconfirmed) return null
  const view = signedOutView(result)
  const nodes = view.parts.map((part) => drawPart(doc, part))
  const done = doc.createElement('button')
  done.type = 'button'
  done.className = 'cs-btn cs-btn-primary'
  done.textContent = 'Done'
  const actions = doc.createElement('div')
  actions.className = 'cs-actions'
  actions.append(done)
  const dialog = openShellDialog('Companion Account', [...nodes, actions], doc)
  done.addEventListener('click', () => dialog.close())
  return dialog
}

function drawPart(doc: Document, part: ViewPart): HTMLElement {
  if (part.kind === 'qr' && part.value) {
    const figure = doc.createElement('figure')
    figure.className = 'cs-portal-qr'
    figure.dataset['part'] = part.kind
    const plate = doc.createElement('div')
    const caption = doc.createElement('figcaption')
    caption.textContent = part.text
    figure.append(plate, caption)
    const value = part.value
    // Loaded when drawn: its vendored encoder is a TypeScript namespace, which the Node unit tests that import this
    // module cannot strip. The SVG is built from the address alone, so no text of the page goes in as HTML.
    void import('./qr-code.ts')
      .then(({ qrCodeSvg }) => { plate.innerHTML = qrCodeSvg(value, { size: 168, label: 'QR code of the sign-in page' }) })
      .catch(() => figure.remove())
    return figure
  }
  const line = doc.createElement('p')
  line.dataset['part'] = part.kind
  line.className = `cs-portal-${part.kind}`
  if (part.kind === 'status') {
    line.classList.add('cs-result')
    line.setAttribute('role', 'status')
    line.setAttribute('aria-live', 'polite')
    if (part.tone) line.dataset['tone'] = part.tone
  }
  line.textContent = part.text
  return line
}

class SignInScreen {
  private state: SignInStep
  private grant: DeviceGrant | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private stopped = false
  /** What else signs in at the server in use, once it has said. `asked` is the server it was asked of. */
  private others: OtherSignIns | null = null
  private asked: string | null = null
  private listening = false
  private settingOpen = false
  private readonly cleanups: Array<() => void> = []
  private readonly doc: Document
  private readonly dialog: HTMLDialogElement
  private readonly body: HTMLElement
  private readonly options: PortalSignInOptions

  constructor(dialog: HTMLDialogElement, body: HTMLElement, options: PortalSignInOptions) {
    this.dialog = dialog
    this.body = body
    this.options = options
    this.doc = body.ownerDocument
    this.state = { step: 'asking', portal: portalAddress() }
  }

  async begin(): Promise<void> {
    await loadPortalSession()
    if (this.stopped) return
    const account = accountStep(this.options, portalSession())
    if (account) {
      this.show(account)
      return
    }
    // A browser page signs in through its server's own link, never with a code.
    if (!isNativeShell()) {
      this.dialog.close()
      return
    }
    const pending = pendingCode()
    if (pending) this.follow(pending)
    else await this.newCode()
  }

  /**
   * Asks the server in use what else signs in there. The screen doesn't wait for it: the code comes from the Portal, and a
   * server that is away takes its time. It is drawn again where the answer changes what it offers.
   */
  private async askOthers(server: string): Promise<void> {
    this.asked = server
    this.others = null
    const others = await otherSignIns()
    if (this.asked !== server) return
    this.others = others
    if (this.state.step === 'asking' || !others.pair || !others.server) this.show({ ...this.state })
  }

  stop(): void {
    this.stopped = true
    this.dropGrant()
    this.stopTicker()
    for (const undo of this.cleanups.splice(0)) undo()
  }

  private context(): ViewContext {
    return {
      now: Date.now(), server: apiBase(), phone: isCapacitorShell(), lost: portalSessionLost(), others: this.others,
    }
  }

  private show(state: SignInStep): void {
    if (this.stopped) return
    this.state = state
    if (this.asked !== apiBase()) void this.askOthers(apiBase())
    const context = this.context()
    const view = signInView(state, context)
    const nodes: Node[] = view.parts.map((part) => drawPart(this.doc, part))
    // While a code is asked for, a QR waits for the server's answer. After that it is offered unless it can't work.
    const qr = this.others?.pair ?? state.step !== 'asking'
    if (context.phone && qr && !isGuestLink(this.doc) && (state.step === 'asking' || state.step === 'code' || state.step === 'problem')) {
      nodes.push(scanPairButton(this.doc, () => {
        // Cancel polling synchronously so an approval cannot race the QR sign-in.
        this.stop()
        this.dialog.close()
      }))
    }
    if (state.step === 'account' && !context.phone) {
      void pairingEnabled(this.doc).then((enabled) => {
        if (!enabled || this.stopped || this.state !== state) return
        const pair = pairLink(this.doc)
        if (pair) this.body.querySelector('.cs-actions')?.before(pair)
      })
    }
    if (view.actions.length) {
      const actions = this.doc.createElement('div')
      actions.className = 'cs-actions'
      view.actions.forEach((action, index) => {
        const button = this.doc.createElement('button')
        button.type = 'button'
        button.className = index === 0 ? 'cs-btn cs-btn-primary' : 'cs-btn cs-btn-quiet'
        button.dataset['action'] = action
        button.textContent = actionText(action, context)
        button.addEventListener('click', () => { void this.act(action, button) })
        actions.append(button)
      })
      nodes.push(actions)
    }
    const setting = this.portalSetting()
    if (setting) nodes.push(setting)
    this.body.replaceChildren(...nodes)
  }

  /** Changes the status line alone, so a selection or the focus elsewhere on the screen is kept. */
  private say(text: string, tone?: 'good' | 'bad'): void {
    const line = this.body.querySelector<HTMLElement>('[data-part="status"]')
    if (!line) return
    line.textContent = text
    if (tone) line.dataset['tone'] = tone
    else delete line.dataset['tone']
  }

  private dropGrant(): void {
    const grant = this.grant
    this.grant = null
    grant?.cancel()
  }

  private async newCode(): Promise<void> {
    this.dropGrant()
    this.stopTicker()
    const portal = portalAddress()
    this.show({ step: 'asking', portal })
    const answer = await requestDeviceCode(portal)
    if (this.stopped || this.state.step !== 'asking') return
    if (!answer.ok) {
      this.show({ step: 'problem', problem: answer.problem, portal })
      return
    }
    this.follow(answer.code)
  }

  private follow(code: DeviceCode): void {
    this.dropGrant()
    const grant = new DeviceGrant(code, {
      onChange: (changed) => {
        if (this.grant !== changed || changed.status === 'approved') return
        if (changed.status !== 'waiting') this.stopTicker()
        this.show({ step: 'code', code: changed.code, status: changed.status, why: changed.why })
      },
      onApproved: (tokens, approved) => { void this.finish(approved.code.portal, tokens) },
    })
    this.grant = grant
    grant.start()
    this.show({ step: 'code', code: grant.code, status: 'waiting' })
    this.startTicker()
    this.listenForReturn()
  }

  private async finish(portal: string, tokens: TokenPair): Promise<void> {
    this.stopTicker()
    this.show({ step: 'finding' })
    // The phone's browser sheet is the app's: closed once it has done its job. A desktop's browser is the person's own.
    closeBrowserSheet()
    const result = await completeSignIn(portal, tokens)
    this.options.onChange?.()
    this.show({ step: 'done', result })
  }

  private startTicker(): void {
    this.stopTicker()
    this.ticker = setInterval(() => {
      if (this.state.step !== 'code' || this.state.status !== 'waiting') {
        this.stopTicker()
        return
      }
      const line = this.body.querySelector('[data-part="countdown"]')
      if (line) line.textContent = countdownText(this.state.code.expiresAt, Date.now())
    }, 1_000)
  }

  private stopTicker(): void {
    if (this.ticker !== null) clearInterval(this.ticker)
    this.ticker = null
  }

  /**
   * Polls again as soon as the interval allows when the app comes back to the front: from the browser sheet, from the
   * desktop's browser, or from the background, where a WebView's timers may have been held.
   */
  private listenForReturn(): void {
    if (this.listening) return
    this.listening = true
    const soon = () => this.grant?.pollSoon()
    const onVisible = () => { if (this.doc.visibilityState === 'visible') soon() }
    this.doc.addEventListener('visibilitychange', onVisible)
    this.cleanups.push(() => this.doc.removeEventListener('visibilitychange', onVisible))
    const win = this.doc.defaultView
    win?.addEventListener('focus', soon)
    this.cleanups.push(() => win?.removeEventListener('focus', soon))
    const plugins = returnPlugins()
    const handles = [
      plugins.App?.addListener?.('appStateChange', ({ isActive }) => { if (isActive) soon() }),
      plugins.Browser?.addListener?.('browserFinished', soon),
    ]
    for (const handle of handles) {
      if (!handle) continue
      void Promise.resolve(handle).then((listener) => {
        if (this.stopped) void listener.remove?.()
        else this.cleanups.push(() => { void listener.remove?.() })
      }).catch(() => undefined)
    }
  }

  private async act(action: SignInAction, button: HTMLButtonElement): Promise<void> {
    switch (action) {
      case 'open': return this.openPage()
      case 'copy': return this.copyCode(button)
      case 'new-code':
      case 'try-again':
        return this.newCode()
      case 'cancel':
      case 'done':
        this.dialog.close()
        return
      case 'sign-out': return this.signOut(button)
      case 'look-again': return this.lookAgain()
      case 'server-sign-in': return this.serverSignIn()
    }
  }

  private async openPage(): Promise<void> {
    if (this.state.step !== 'code') return
    const open = systemBrowser()
    if (!open) {
      this.say('This app cannot open a browser. Enter the code on another device.', 'bad')
      return
    }
    try {
      await open(this.state.code.verificationUriComplete)
    } catch {
      this.say('The sign-in page did not open. Enter the code on another device.', 'bad')
    }
  }

  private async copyCode(button: HTMLButtonElement): Promise<void> {
    if (this.state.step !== 'code') return
    const code = formatUserCode(this.state.code.userCode)
    try {
      const clipboard = this.doc.defaultView?.navigator.clipboard
      if (!clipboard) throw new Error('No clipboard here')
      await clipboard.writeText(code)
      button.textContent = 'Copied'
    } catch {
      // Selected, so a long press or the keyboard can copy it.
      const line = this.body.querySelector('[data-part="code"]')
      if (line) this.doc.getSelection()?.selectAllChildren(line)
      this.say('Select the code to copy it.')
    }
  }

  private async signOut(button: HTMLButtonElement): Promise<void> {
    button.disabled = true
    this.dropGrant()
    this.say('Signing out…')
    const result = await signOut()
    this.options.onChange?.()
    this.show({ step: 'signed-out', result })
  }

  private async lookAgain(): Promise<void> {
    if (this.state.step !== 'account') return
    const account = this.state.account
    this.say('Looking for your servers…')
    const found = await lookAgain()
    this.options.onChange?.()
    const session = portalSession()
    if (!found || !session) {
      this.show({ step: 'account', account, session, note: 'This sign-in has ended. Sign in again.' })
      return
    }
    this.show({ step: 'account', account, session, found })
  }

  private async serverSignIn(): Promise<void> {
    try {
      // The server's own sign-in, in the browser. Its return is finished by the page (initShellSignIn).
      await beginShellSignIn()
      this.dialog.close()
    } catch {
      this.say('This app cannot open the server\'s sign-in.', 'bad')
    }
  }

  /** The Portal address, under the code: the build's, or one the person set (a test or staging Portal). */
  private portalSetting(): HTMLDetailsElement | null {
    const step = this.state.step
    if (!isNativeShell() || (step !== 'asking' && step !== 'code' && step !== 'problem')) return null
    const doc = this.doc
    const details = doc.createElement('details')
    details.className = 'cs-portal-setting'
    details.open = this.settingOpen
    details.addEventListener('toggle', () => { this.settingOpen = details.open })
    const summary = doc.createElement('summary')
    summary.textContent = `Portal: ${hostOf(portalAddress())}`
    const form = doc.createElement('form')
    form.className = 'cs-server-form'
    form.noValidate = true
    const label = doc.createElement('label')
    const caption = doc.createElement('span')
    caption.textContent = 'Portal address'
    const input = doc.createElement('input')
    input.type = 'url'
    input.name = 'portal'
    input.inputMode = 'url'
    input.spellcheck = false
    input.setAttribute('autocapitalize', 'off')
    input.placeholder = DEFAULT_PORTAL_URL
    input.value = savedPortalAddress() ?? ''
    label.append(caption, input)
    const actions = doc.createElement('div')
    actions.className = 'cs-actions'
    const save = doc.createElement('button')
    save.type = 'submit'
    save.className = 'cs-btn cs-btn-quiet'
    save.textContent = 'Use this Portal'
    const reset = doc.createElement('button')
    reset.type = 'button'
    reset.className = 'cs-btn cs-btn-quiet'
    reset.textContent = 'Use the default'
    actions.append(save, reset)
    const result = doc.createElement('p')
    result.className = 'cs-result'
    result.setAttribute('role', 'status')
    form.append(label, actions, result)
    details.append(summary, form)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const parsed = parseServerAddress(input.value, doc.defaultView?.location.origin)
      if (!parsed.ok) {
        result.textContent = PORTAL_ADDRESS_TEXT[parsed.problem]
        result.dataset['tone'] = 'bad'
        return
      }
      if (!savePortalAddress(parsed.origin)) {
        result.textContent = 'This device did not keep the address. Its storage may be blocked.'
        result.dataset['tone'] = 'bad'
        return
      }
      void this.newCode()
    })
    reset.addEventListener('click', () => {
      savePortalAddress(null)
      void this.newCode()
    })
    return details
  }
}
