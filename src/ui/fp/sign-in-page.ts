/**
 * Sign in with Companion Account (A02) and a typed server's sign-in (A02b), in the first run
 * (docs/factory/29-footprint-redesign/0003). A new face on today's Companion Account sign-in: the code, the polling,
 * the server lookup and the token store are src/shared/portal-device-sign-in.ts's, as src/ui/portal-sign-in-dialog.ts
 * uses them.
 *
 * The page asks the Portal for a code and shows it as the page's largest text, with its countdown, Open sign-in page
 * (the approval page in the system browser, the code filled in) and Copy code. Once the person approves, the servers on
 * the account are looked up without taking one (`defer`) and a sheet shows the Scan server found with its full host.
 * Nothing connects until Connect. The authenticated whoami verifies a protected server. A server with sign-in off
 * must answer /health before it is kept, asked with the same token: a Companion Hub's login may stand in front of it.
 * Each way this can fail is an error card that says what fixes it. A state the design gives no words for keeps today's
 * (portal-sign-in-dialog.ts).
 *
 * The words are in SIGN_IN_COPY and signInErrorView(), which tests/unit/node/footprint_first_run.test.ts reads.
 */
import { apiBase, isNativeShell } from '../../shared/api-base.ts'
import {
  completeSignIn,
  DeviceGrant,
  formatUserCode,
  foundServerFetch,
  lookAgain,
  pendingCode,
  portalAddress,
  requestDeviceCode,
  savePendingCode,
  takeFoundServers,
  type CodeProblem,
  type DeviceCode,
  type FoundServers,
  type SignInResult,
} from '../../shared/portal-device-sign-in.ts'
import { loadPortalSession, portalSession, type TokenPair } from '../../shared/portal-session.ts'
import { closeBrowserSheet, systemBrowser } from '../../shared/shell-sign-in.ts'
import { headsetGuidance } from '../platform-advice.ts'
import { phonePairChoices } from '../pair-entry.ts'
import type { OtherSignIns } from '../scan-pair.ts'
import { CHECK_TEXT, checkServer } from '../server-setting.ts'
import { approvalAddress, CODE_PROBLEM_TEXT, countdownText, ENDED_TEXT, SCAN_CHECK_TEXT, SCAN_PROBLEM_TEXT } from '../portal-sign-in-dialog.ts'
import { serverHost } from '../../capture/keyframe-consent.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { namingDevice } from './device-word.ts'
import { h } from './dom.ts'
import { fpErrorCard } from './notices.ts'
import { openPage, type PageHandle } from './page.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'

/** A server to connect to: its origin and the name it goes by (beta-red). */
export interface FoundServer {
  origin: string
  name: string
}

/** The design's words for A02 and A02b. `portal` is the Portal's host (hub.ci.computer); `name` a server's. */
export const SIGN_IN_COPY = {
  back: 'Back',
  title: 'Sign in with Companion Account',
  asking: (portal: string) => `Asking ${portal} for a code`,
  /** The body, then the approval address, kept on one line, with its full stop. */
  body: 'Open the sign-in page to approve this phone, or enter the code on another device at',
  open: 'Open sign-in page',
  copy: 'Copy code',
  copied: 'Code copied',
  waiting: 'Waiting for approval',
  newCode: 'New code',
  typeAddress: 'Type the address',
  approved: 'Approved. Finding your server and Companion Memory.',
  foundTitle: (name: string) => `Connect to ${name}?`,
  foundWithMemory: 'Found on your account, with Companion Memory. This phone sends its scans to your server. You choose if Memory gets them.',
  foundWithoutMemory: 'Found on your account.',
  connect: 'Connect',
  cancel: 'Cancel',
  connecting: (name: string) => `Connecting to ${name}`,
  tryAgain: 'Try again',
  noServer: 'No server yet?',
  /** A02b: a typed server with sign-in on. */
  serverAsks: (name: string) => `${name} asks you to sign in.`,
  serverInstead: (name: string) => `Sign in at ${name} instead`,
  /** A02b for an address that redirects. CHECK_TEXT.redirected under it says why. */
  signInFirst: (name: string) => `Sign in to connect to ${name}`,
} as const

/** The design's error words. */
export const SIGN_IN_ERRORS = {
  declined: 'The sign-in was declined. Get a new code to try again.',
  runOut: 'This code has run out. Get a new code to try again.',
  portalNotAnswering: (portal: string) => `Can't reach ${portal}. Check the network and try again.`,
  noHubPicked: 'No Hub was picked when you approved, so no server was looked for. Sign in again and pick your Hub.',
  noneOnAccount: 'You\'re signed in, but there\'s no Companion Scan server on your account yet.',
  notAnswering: 'Your server is on your account, but it didn\'t answer from here. Check that this phone is on the same network as your Hub.',
} as const

/** What fixes an error: a new code, the same step again, typing the address, or the No server yet? sheet. */
export type SignInFix = 'new-code' | 'try-again' | 'type-address' | 'no-server'

/** Why the page stopped: no code, a code that ended, a sign-in this device could not keep, or no server to connect. */
export type SignInError =
  | { kind: 'code'; problem: CodeProblem }
  | { kind: 'ended'; why: 'denied' | 'expired' | 'invalid-grant' | 'spent' | 'refused' }
  | { kind: 'not-kept' }
  | { kind: 'scan'; problem: NonNullable<FoundServers['scanProblem']> }
  | { kind: 'not-answering' }
  | { kind: 'denied-server'; host: string; check: 'refused' | 'not-allowed' }

/** The error card's words and its fixes, primary first. */
export function signInErrorView(error: SignInError, portal: string, headset = false): { message: string; fixes: SignInFix[] } {
  const notAnswering = headset ? 'Your server did not answer. Check that your headset can reach your Hub.' : namingDevice(SIGN_IN_ERRORS.notAnswering)
  switch (error.kind) {
    case 'code':
      return error.problem === 'unreachable'
        ? { message: SIGN_IN_ERRORS.portalNotAnswering(portal), fixes: ['try-again', 'type-address'] }
        : { message: CODE_PROBLEM_TEXT[error.problem](portal), fixes: ['try-again', 'type-address'] }
    case 'ended':
      if (error.why === 'denied') return { message: SIGN_IN_ERRORS.declined, fixes: ['new-code'] }
      if (error.why === 'expired') return { message: SIGN_IN_ERRORS.runOut, fixes: ['new-code'] }
      return { message: ENDED_TEXT[error.why], fixes: ['new-code'] }
    case 'not-kept':
      return { message: 'This device could not keep the sign-in, so it was ended. Try again.', fixes: ['new-code'] }
    case 'denied-server':
      return { message: `Found ${error.host}.${SCAN_CHECK_TEXT[error.check]}`, fixes: ['new-code', 'type-address'] }
    case 'not-answering':
      return { message: notAnswering, fixes: ['try-again', 'type-address'] }
    case 'scan':
      switch (error.problem) {
        case 'no-device': return { message: SIGN_IN_ERRORS.noHubPicked, fixes: ['new-code'] }
        case 'none-listed': return { message: SIGN_IN_ERRORS.noneOnAccount, fixes: ['type-address', 'no-server'] }
        case 'no-answer':
        case 'unusable':
          return { message: notAnswering, fixes: ['try-again', 'type-address'] }
        case 'lookup-failed': return { message: SIGN_IN_ERRORS.portalNotAnswering(portal), fixes: ['try-again', 'type-address'] }
        case 'not-kept': return { message: SCAN_PROBLEM_TEXT['not-kept'], fixes: ['try-again', 'type-address'] }
      }
  }
}

/** The found sheet's line: with a Memory on the account, or without one. */
export function foundLine(memory: string | null, headset = false): string {
  if (headset && memory) return 'Found on your account, with Companion Memory. This headset sends its scans to your server. You choose if Memory gets them.'
  return memory ? namingDevice(SIGN_IN_COPY.foundWithMemory) : SIGN_IN_COPY.foundWithoutMemory
}

/** The name a server goes by: the first label of its host (beta-red), or the whole host for an IP address. */
export function serverName(origin: string): string {
  let hostname: string
  try {
    hostname = new URL(origin).hostname
  } catch {
    return origin
  }
  if (/^[\d.]+$/.test(hostname) || hostname.includes(':') || hostname.startsWith('[')) return hostname
  return hostname.split('.')[0] || hostname
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

export interface SignInPageOptions {
  doc?: Document
  /** Connect said yes and the server is this device's now. Resolves once the next page is up. */
  onConnected: (server: FoundServer) => Promise<void>
  /** Type the address: back to the welcome page, with the address sheet up. */
  onTypeAddress: () => void
  /** No server yet?: the sheet that says how to get one. */
  onNoServer: () => void
  /** A sign-in QR can't work at the server in use (otherSignIns, ../scan-pair.ts), so none is offered. */
  noQr?: boolean
}

interface ReturnHandle { remove?: () => unknown }
interface ReturnPlugins {
  App?: { addListener?: (event: 'appStateChange', listener: (state: { isActive?: boolean }) => void) => Promise<ReturnHandle> | ReturnHandle }
  Browser?: { addListener?: (event: 'browserFinished', listener: () => void) => Promise<ReturnHandle> | ReturnHandle }
}

/** Opens A02 over the welcome page. Goes on with a code an earlier page was showing, or with the sign-in already held. */
export function openSignInPage(options: SignInPageOptions): PageHandle {
  const doc = options.doc ?? document
  const headset = headsetGuidance(doc)
  const portal = hostOf(portalAddress())
  const heading = h(doc, 'h1', 'fp-t-title fp-signin-title', {}, [SIGN_IN_COPY.title])
  const lede = h(doc, 'p', 'fp-t-body fp-signin-lede', {}, [])
  const code = h(doc, 'p', 'fp-signin-code', { role: 'text' }, [])
  const expires = h(doc, 'p', 'fp-t-secondary fp-tnum fp-signin-expires', { role: 'timer' }, [])
  const codeBlock = h(doc, 'div', 'fp-signin-code-block', {}, [code, expires])
  const open = fpButton(doc, { label: SIGN_IN_COPY.open, kind: 'primary', icon: 'external-link', block: true })
  const copy = fpButton(doc, { label: SIGN_IN_COPY.copy, kind: 'secondary', icon: 'copy', block: true })
  const ways = h(doc, 'div', 'fp-signin-ways', {}, [open, copy])
  const statusText = h(doc, 'span', 'fp-signin-status-text', {}, [])
  const status = h(doc, 'p', 'fp-t-secondary fp-signin-status', { role: 'status', 'aria-live': 'polite' }, [
    h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }),
    statusText,
  ])
  const newCodeButton = fpButton(doc, { label: SIGN_IN_COPY.newCode, kind: 'text' })
  newCodeButton.classList.add('is-flush')
  const typeButton = fpButton(doc, { label: SIGN_IN_COPY.typeAddress, kind: 'text' })
  const foot = h(doc, 'div', 'fp-signin-foot', {}, [newCodeButton, typeButton])
  const errorSlot = h(doc, 'div', 'fp-signin-error', {}, [])

  let grant: DeviceGrant | null = null
  let shown: DeviceCode | null = null
  let ticker: ReturnType<typeof setInterval> | null = null
  let foundSheet: SheetHandle | null = null
  let stopped = false
  const cleanups: Array<() => void> = []

  const stopTicker = (): void => {
    if (ticker !== null) clearInterval(ticker)
    ticker = null
  }
  const dropGrant = (): void => {
    const held = grant
    grant = null
    held?.cancel()
  }
  const stop = (): void => {
    stopped = true
    dropGrant()
    stopTicker()
    for (const undo of cleanups.splice(0)) undo()
  }

  const forgetAttempt = (code: DeviceCode): void => {
    const pending = pendingCode()
    if (pending?.portal === code.portal && pending.deviceCode === code.deviceCode) savePendingCode(null)
  }

  // Only the phone has a separate camera action. Close the page first so a poll
  // returning during QR sign-in cannot replace the session the person chooses.
  const qr = headset || options.noQr ? undefined : phonePairChoices(doc, apiBase() || undefined, () => {
    page.close()
    // A stored account can skip follow() entirely, leaving an old code behind.
    // Forget just that attempt, never the account or a newer sign-in.
    if (resumed) forgetAttempt(resumed)
  })[0]
  const resumed = qr ? pendingCode() : null
  if (qr) ways.append(qr)

  const page = openPage(doc, {
    heading,
    back: { label: SIGN_IN_COPY.back },
    className: 'fp-signin',
    body: [heading, lede, codeBlock, errorSlot, ways, status, foot],
    onClose: stop,
  })

  /** The phone can switch to QR while waiting or after a failure, never while keeping an approval. */
  const showParts = (mode: 'asking' | 'code' | 'finding' | 'error'): void => {
    lede.hidden = mode === 'error' || mode === 'finding'
    codeBlock.hidden = mode !== 'code'
    open.hidden = mode !== 'code'
    copy.hidden = mode !== 'code'
    ways.hidden = mode !== 'code' && (!qr || mode === 'finding')
    status.hidden = mode === 'error'
    foot.hidden = mode !== 'code'
    errorSlot.hidden = mode !== 'error'
    if (mode !== 'error') errorSlot.replaceChildren()
  }

  const setLede = (address: string): void => {
    const body = headset ? 'To approve this headset, open the sign-in page or enter the code on another device at' : namingDevice(SIGN_IN_COPY.body)
    lede.replaceChildren(`${body} `, h(doc, 'span', 'fp-nowrap', {}, [`${address}.`]))
  }

  const showError = (error: SignInError): void => {
    if (stopped) return
    stopTicker()
    const view = signInErrorView(error, portal, headset)
    const actions = view.fixes.map((fix, index) => {
      const button = fpButton(doc, { label: fixLabel(fix), kind: index === 0 ? 'secondary' : 'text' })
      button.addEventListener('click', () => { void fixWith(fix) })
      return button
    })
    showParts('error')
    errorSlot.replaceChildren(fpErrorCard(doc, { message: view.message, actions }))
  }

  const fixLabel = (fix: SignInFix): string => {
    switch (fix) {
      case 'new-code': return SIGN_IN_COPY.newCode
      case 'try-again': return SIGN_IN_COPY.tryAgain
      case 'type-address': return SIGN_IN_COPY.typeAddress
      case 'no-server': return SIGN_IN_COPY.noServer
    }
  }

  let retry: () => Promise<void> = async () => newCode()
  const fixWith = async (fix: SignInFix): Promise<void> => {
    switch (fix) {
      case 'new-code': return newCode()
      case 'try-again': return retry()
      case 'type-address':
        page.close()
        options.onTypeAddress()
        return
      case 'no-server':
        options.onNoServer()
        return
    }
  }

  const newCode = async (): Promise<void> => {
    dropGrant()
    stopTicker()
    retry = newCode
    setLede(`${portal}/device`)
    statusText.textContent = SIGN_IN_COPY.asking(portal)
    showParts('asking')
    const answer = await requestDeviceCode(portalAddress())
    if (stopped) return
    if (!answer.ok) {
      showError({ kind: 'code', problem: answer.problem })
      return
    }
    follow(answer.code)
  }

  const follow = (deviceCode: DeviceCode): void => {
    dropGrant()
    const next = new DeviceGrant(deviceCode, {
      persist: qr ? (code) => {
        if (code) savePendingCode(code)
        else forgetAttempt(deviceCode)
      } : undefined,
      onChange: (changed) => {
        if (grant !== changed || changed.status === 'approved' || changed.status === 'waiting') return
        if (changed.status === 'cancelled') return
        if (changed.status === 'start-over') showError({ kind: 'ended', why: changed.why ?? 'refused' })
        else showError({ kind: 'ended', why: changed.status })
      },
      onApproved: (tokens, approved) => { void finish(approved.code.portal, tokens) },
    })
    grant = next
    next.start()
    shown = next.code
    copy.querySelector('.fp-btn-label')!.textContent = SIGN_IN_COPY.copy
    setLede(approvalAddress(next.code))
    const plain = formatUserCode(next.code.userCode)
    code.textContent = plain
    // Read a character at a time: W, D, J, B, M, J, H, T.
    code.setAttribute('aria-label', plain.replace(/-/g, '').split('').join(', '))
    expires.textContent = countdownText(next.code.expiresAt, Date.now())
    statusText.textContent = SIGN_IN_COPY.waiting
    showParts('code')
    stopTicker()
    ticker = setInterval(() => {
      if (!grant || grant.status !== 'waiting') {
        stopTicker()
        return
      }
      expires.textContent = countdownText(grant.code.expiresAt, Date.now())
    }, 1_000)
  }

  const finish = async (portalOrigin: string, tokens: TokenPair): Promise<void> => {
    stopTicker()
    statusText.textContent = SIGN_IN_COPY.approved
    showParts('finding')
    closeBrowserSheet()
    const result: SignInResult = await completeSignIn(portalOrigin, tokens, { defer: true })
    if (stopped) return
    if (!result.kept) {
      showError({ kind: 'not-kept' })
      return
    }
    retry = lookUp
    found(result)
  }

  const lookUp = async (): Promise<void> => {
    statusText.textContent = SIGN_IN_COPY.approved
    showParts('finding')
    const result = await lookAgain({ defer: true })
    if (stopped) return
    if (!result) {
      await newCode()
      return
    }
    found(result)
  }

  const found = (result: FoundServers): void => {
    if (!result.scan) {
      showError({ kind: 'scan', problem: result.scanProblem ?? 'none-listed' })
      return
    }
    const { origin, name, check } = result.scan
    if (check === 'refused' || check === 'not-allowed') {
      showError({ kind: 'denied-server', host: serverHost(origin), check })
      return
    }
    const server: FoundServer = { origin, name }
    const host = h(doc, 'p', 'fp-t-secondary fp-found-host', {}, [serverHost(server.origin)])
    const what = h(doc, 'p', 'fp-t-body fp-found-what', {}, [foundLine(result.memory, headset)])
    const connect = fpButton(doc, { label: SIGN_IN_COPY.connect, kind: 'primary', block: true })
    const cancel = fpButton(doc, { label: SIGN_IN_COPY.cancel, kind: 'secondary', block: true })
    let connecting = false
    let leaving = false
    // Cancel, Back, the scrim or a drag while nothing connects: the welcome page again, with the sign-in kept. The page
    // closes the sheet above it in the same step.
    const leave = (): void => {
      if (leaving || connecting || !page.open) return
      leaving = true
      page.close()
    }
    const sheet = openSheet(doc, {
      title: SIGN_IN_COPY.foundTitle(server.name),
      body: [host, what],
      actions: [connect, cancel],
      className: 'fp-found',
      describedBy: what,
      onClose: () => {
        foundSheet = null
        leave()
      },
    })
    foundSheet = sheet
    cancel.addEventListener('click', leave)
    connect.addEventListener('click', () => {
      if (connecting) return
      connecting = true
      setButtonBusy(doc, connect, SIGN_IN_COPY.connecting(server.name))
      setSheetBusy(sheet, true)
      void (async () => {
        // A Hub's login protects /health too, and the shell adds no token for a server not yet selected.
        const verified = check === 'accepted' || await checkServer(server.origin, foundServerFetch(result)) === 'ok'
        if (stopped) return
        const taken = verified ? await takeFoundServers(result) : null
        if (stopped) return
        if (!taken?.scan) {
          setSheetBusy(sheet, false)
          sheet.close()
          retry = lookUp
          showError(taken ? { kind: 'scan', problem: taken.scanProblem ?? 'not-kept' } : { kind: 'not-answering' })
          return
        }
        await options.onConnected(server)
      })()
    })
  }

  open.addEventListener('click', () => {
    if (!shown) return
    const opener = systemBrowser()
    const url = shown.verificationUriComplete
    if (opener) void opener(url).catch(() => undefined)
    else doc.defaultView?.open(url, '_blank', 'noopener')
  })
  copy.addEventListener('click', () => {
    if (!shown) return
    const plain = formatUserCode(shown.userCode)
    const label = copy.querySelector('.fp-btn-label')
    void Promise.resolve(doc.defaultView?.navigator.clipboard?.writeText(plain))
      .then(() => { if (label) label.textContent = SIGN_IN_COPY.copied })
      .catch(() => { doc.getSelection?.()?.selectAllChildren(code) })
  })
  newCodeButton.addEventListener('click', () => { void newCode() })
  typeButton.addEventListener('click', () => {
    page.close()
    options.onTypeAddress()
  })

  // Polls again as soon as the interval allows when the app comes back from the browser.
  const soon = (): void => grant?.pollSoon()
  const onVisible = (): void => { if (doc.visibilityState === 'visible') soon() }
  doc.addEventListener('visibilitychange', onVisible)
  cleanups.push(() => doc.removeEventListener('visibilitychange', onVisible))
  const plugins = (globalThis as { Capacitor?: { Plugins?: ReturnPlugins } }).Capacitor?.Plugins ?? {}
  for (const handle of [
    plugins.App?.addListener?.('appStateChange', ({ isActive }) => { if (isActive) soon() }),
    plugins.Browser?.addListener?.('browserFinished', soon),
  ]) {
    if (!handle) continue
    void Promise.resolve(handle).then((listener) => {
      if (stopped) void listener.remove?.()
      else cleanups.push(() => { void listener.remove?.() })
    }).catch(() => undefined)
  }
  cleanups.push(() => foundSheet?.close())

  void (async () => {
    await loadPortalSession()
    if (stopped) return
    // Signed in already (a sign-in kept from before, or one whose server was not connected): straight to the lookup.
    if (portalSession()) {
      await lookUp()
      return
    }
    const pending = isNativeShell() ? pendingCode() : null
    if (pending) {
      setLede(approvalAddress(pending))
      follow(pending)
    } else {
      await newCode()
    }
  })()

  return page
}

export interface ServerSignInOptions {
  doc?: Document
  server: FoundServer
  /** Sign in with Companion Account: A02. */
  onCompanion: () => void
  /** Sign in at the server instead: its own sign-in in the browser. */
  onServer: () => void
  onCancel?: () => void
  /**
   * The address sends the app to another page first, as a Companion Hub's login does. That login takes only the Companion
   * Account's token from an app: the server's own sign-in and a sign-in code each need a request that it turns away. So
   * the account is the one way offered, and the sheet says why.
   */
  redirected?: boolean
  /**
   * What else than the account signs in there, all of it unless said. Behind a Companion Hub's login nothing does, also
   * when that login lets the account through and it is Scan that refuses it.
   */
  others?: OtherSignIns
}

/** A02b: a typed server with sign-in on asks first. Its host under the title, the account first, its own sign-in second. */
export function openServerSignInSheet(options: ServerSignInOptions): SheetHandle {
  const doc = options.doc ?? document
  const host = h(doc, 'p', 'fp-t-secondary fp-found-host', {}, [serverHost(options.server.origin)])
  const why = options.redirected ? h(doc, 'p', 'fp-t-body fp-found-what', {}, [CHECK_TEXT.redirected]) : null
  const companion = fpButton(doc, { label: SIGN_IN_COPY.title, kind: 'primary', icon: 'log-in', block: true })
  const instead = fpButton(doc, { label: SIGN_IN_COPY.serverInstead(options.server.name), kind: 'secondary', block: true })
  const cancel = fpButton(doc, { label: SIGN_IN_COPY.cancel, kind: 'text' })
  let chosen = false
  const closeForPairing = (): void => {
    chosen = true
    sheet.close()
  }
  const works = options.redirected ? { pair: false, server: false } : options.others ?? { pair: true, server: true }
  const others = [...(works.pair ? phonePairChoices(doc, options.server.origin, closeForPairing) : []), ...(works.server ? [instead] : [])]
  const sheet = openSheet(doc, {
    title: (options.redirected ? SIGN_IN_COPY.signInFirst : SIGN_IN_COPY.serverAsks)(options.server.name),
    body: [host, why],
    actions: [companion, ...others, cancel],
    className: 'fp-server-sign-in',
    describedBy: why ?? host,
    onClose: () => { if (!chosen) options.onCancel?.() },
  })
  companion.addEventListener('click', () => {
    chosen = true
    sheet.close()
    options.onCompanion()
  })
  instead.addEventListener('click', () => {
    chosen = true
    sheet.close()
    options.onServer()
  })
  cancel.addEventListener('click', () => sheet.close())
  return sheet
}
