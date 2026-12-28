/**
 * First-run status rows: what this install can reach, read from three endpoints
 * on the Scan server. In a browser that server is the page's own origin. In a
 * native shell it is the address saved on the device (or the build's
 * VITE_API_BASE), and apiUrl() puts it in front of each path. A shell also gets
 * a Server row of its own, which names that server and opens the form that sets
 * it (src/ui/server-setting.ts).
 *
 *   Companion Memory  GET /memory/status        { enabled, reachable? }
 *   Model             GET /health               { model, engineLoadState }
 *   Sign-in           GET /authenticate/status  { enabled }
 *
 * Read-only. Nothing goes to a third-party host and nothing is recorded. Only
 * the fields named above are copied out of each response, so a URL or token the
 * server returns cannot reach the screen.
 *
 * The copy lives here and nowhere else. The first-run screen is word-budgeted
 * (tests/unit/node/startup_word_budget.test.ts), and that budget counts these
 * rows for every state they can show.
 */
import { apiBase, apiCredentials, apiUrl, appHasNoServer, isCapacitorShell, isNativeShell, staticScanSite } from '../shared/api-base.ts'
import { SIGN_IN_HREF, signInHref } from '../shared/sign-in-link.ts'
import { shellSignedIn } from '../shared/shell-sign-in.ts'
import { signOut } from '../shared/sign-out.ts'
import { missingScanRoute, serverAnsweredAt } from '../project/server-problem.ts'
import { accountAfter } from './account-chip.ts'
import { otherSignIns } from './scan-pair.ts'
import { openScanPairDialog } from './scan-pair-dialog.ts'
import { headsetGuidance } from './platform-advice.ts'
import { enterCodeLink, ENTER_CODE_LABEL, isGuestLink, pairLink, SCAN_QR_LABEL, scanPairButton } from './pair-entry.ts'
import { checkServer, mountServerForm } from './server-setting.ts'
import { ACCOUNT_MANAGEMENT_URL, openInAppSheet, openLegalNotices } from './legal-notices.ts'
import { keepRunInNewTab } from '../shared/app-launch.ts'
import { serverProblemText } from './fp/problem-copy.ts'
import { openPortalSignIn, openSignOutResult } from './portal-sign-in-dialog.ts'
import { ensureShellStyles } from './shell-dialog.ts'

export interface MemoryStatus {
  enabled: boolean
  /** Present once the server has probed Companion Memory. */
  reachable?: boolean
}

export interface EngineStatus {
  /** The model in use, as /health names it, e.g. "Ollama/qwen3-vl:4b". */
  model: string
  engineLoadState: 'loading' | 'ready' | 'failed'
  /** The server's version, when it names one (Settings > Your server > Details). */
  version?: string
}

export interface SignInStatus {
  enabled: boolean
  /**
   * A session the server accepts: a browser's cookie, or a shell's token (its own sign-in's, or the Portal's). With
   * sign-in off at the server, a shell's Portal sign-in for that server, which a Companion Hub's login lets it in by.
   */
  signedIn?: boolean
  /** Set after a shell sign-in that did not finish. The control shows it and still starts another try. */
  problem?: string
}

/**
 * A null field means that endpoint did not answer usefully. Its row says so. All three null is one Server row instead.
 * `memory` is SIGNED_OUT when Companion Memory answered 401 and sign-in is on: the server is there and wants a sign-in first. With sign-in off, that 401 is no answer.
 */
export interface FtueSnapshot {
  memory: MemoryStatus | typeof SIGNED_OUT | null
  engine: EngineStatus | null
  signIn: SignInStatus | null
  /** The server's host, when a login in front of it asks first, as a Companion Hub's does. None of the three answers then. */
  behind?: string
}

export interface FtueRow {
  label?: string
  text?: string
  /**
   * The sign-in control. It returns to the scanner, not the editor. In a shell it opens the Companion
   * Account screen, which signs in at the Portal with a code (src/ui/portal-sign-in-dialog.ts).
   */
  link?: { href: string, text: string }
  /** In a signed-out browser, pair this browser by typing the code from another screen. */
  enterCode?: boolean
  /**
   * A control drawn as a button after the row's text. `server` opens a shell's Scan server form;
   * `legal` opens a shell's legal notices (src/ui/legal-notices.ts); `sign-out` signs out, in a
   * browser or a shell (src/shared/sign-out.ts).
   */
  control?: { action: 'server' | 'legal' | 'sign-out' | 'scan-qr', text: string }
  /** A saved phone server also accepts a code without opening the camera. */
  manualPair?: boolean
  /** A signed-in shell's link, after the row's text, to the account's settings page, where the account is deleted. */
  account?: { href: string, text: string }
}

/**
 * What only a native shell adds to the rows: the Scan server it is set to, as an
 * origin, or null when none is set. A browser passes nothing, and its rows are
 * the ones it has always drawn.
 */
export interface ShellServer {
  origin: string | null
  /** Phone apps can read a QR code even before a first Scan server has been saved. False where none can work there. */
  phone?: boolean
}

export { SIGN_IN_HREF }
/** The control's words after a shell sign-in that failed. Short on purpose: the first-run word budget is tight. */
export const SIGN_IN_FAILED = 'Sign-in failed. Try again.'

const UNAVAILABLE = 'Status unavailable.'
/** An endpoint's answer to a request without its session (a 401). The server is there, so this is not a failure. */
export const SIGNED_OUT = 'signed-out' as const
const NO_SERVER = 'None answered. Sign-in, saved projects and object labels need one.'
/** A shell with no Scan server address yet. */
export const SERVER_NONE_SET = 'None set. Sign-in, saved projects and object labels need one.'
const FETCH_TIMEOUT_MS = 8_000
/** The first run waits for this answer, as long as it waits for the capability report (src/shared/server-capabilities.ts). */
const SITE_CHECK_TIMEOUT_MS = 5_000

export function ftueRows(s: FtueSnapshot, shell?: ShellServer, offerCode = false): FtueRow[] {
  if (shell) return shellRows(s, shell)
  // Nothing answered, which is what the static public site always sees. One plain
  // row says more than three that each read "Status unavailable."
  if (!s.memory && !s.engine && !s.signIn) {
    return s.behind ? [asksRow(s.behind), { link: { href: '', text: 'Sign in' } }] : [{ label: 'Server', text: NO_SERVER }]
  }
  const signIn = signInRow(s.signIn)
  if (offerCode && signIn.link && !s.signIn?.problem) {
    signIn.link.text = 'Sign in'
    signIn.enterCode = true
  }
  return [memoryRow(s.memory), modelRow(s.engine), signIn]
}

/**
 * A shell's rows. The Server row comes first and always has a control, because in a
 * shell the server is the person's to choose: none set yet, set but silent, or set
 * and answering (then the three status rows follow it). The row names the server by
 * its host, which the person typed; nothing a server returns is shown. The last row
 * opens the legal notices, which the XR Engine licence asks an app to carry where a
 * person can find them; this overlay is reachable at any time through the help button.
 */
function shellRows(s: FtueSnapshot, shell: ShellServer): FtueRow[] {
  const rows = serverRows(s, shell)
  if (shell.phone && !s.signIn?.signedIn && s.signIn?.enabled !== false) {
    // A saved server can accept the short code without opening the camera.
    const signIn = rows.find(row => row.link)?.link
    if (signIn && !s.signIn?.problem) signIn.text = 'Companion Account'
    else if (signIn?.text === SIGN_IN_FAILED) signIn.text = 'Sign-in failed. Retry'
    rows.push(shell.origin && s.signIn?.enabled
      ? { control: { action: 'scan-qr', text: 'Scan QR' }, manualPair: true }
      : { control: { action: 'scan-qr', text: SCAN_QR_LABEL } })
  }
  return [...rows, { control: { action: 'legal', text: 'Legal notices' } }]
}

function serverRows(s: FtueSnapshot, shell: ShellServer): FtueRow[] {
  if (!shell.origin) return [{ label: 'Server', text: SERVER_NONE_SET, control: { action: 'server', text: 'Add server' } }]
  const host = new URL(shell.origin).host
  const change = { action: 'server', text: 'Change' } as const
  if (!s.memory && !s.engine && !s.signIn) {
    if (s.behind) return [{ ...asksRow(s.behind), control: change }, signInRow({ enabled: true })]
    return [{ label: 'Server', text: `${host} did not answer. Sign-in, saved projects and object labels need it.`, control: change }]
  }
  return [{ label: 'Server', text: host, control: change }, memoryRow(s.memory), modelRow(s.engine), shellSignInRow(s.signIn)]
}

/** Home says the same of the same server (./fp/problem-copy.ts). */
function asksRow(host: string): FtueRow {
  return { label: 'Server', text: serverProblemText({ kind: 'sign-in' }, host) }
}

/** A signed-in app offers account deletion on the row that says so, by the link Legal notices has (App Review 5.1.1(v)). */
function shellSignInRow(s: SignInStatus | null): FtueRow {
  const row = signInRow(s)
  return s?.signedIn ? { ...row, account: { href: ACCOUNT_MANAGEMENT_URL, text: 'Delete account' } } : row
}

function memoryRow(m: MemoryStatus | typeof SIGNED_OUT | null): FtueRow {
  const label = 'Companion Memory'
  if (m === SIGNED_OUT) return { label, text: 'Sign in to check Companion Memory.' }
  if (!m) return { label, text: UNAVAILABLE }
  if (!m.enabled) return { label, text: 'Not connected. Connect Companion Memory in Companion Hub.' }
  if (m.reachable === false) return { label, text: 'Set up, but not reachable.' }
  return { label, text: 'Connected.' }
}

function modelRow(e: EngineStatus | null): FtueRow {
  const label = 'Model'
  if (!e) return { label, text: UNAVAILABLE }
  const name = e.model.replace(/^Ollama\//, '')
  if (e.engineLoadState === 'ready') return { label, text: `${name} loaded.` }
  if (e.engineLoadState === 'loading') return { label, text: `Loading ${name}.` }
  return {
    label,
    text: `${name} did not load. Scans run in server-only mode, and object labels will not be produced.`,
  }
}

function signInRow(s: SignInStatus | null): FtueRow {
  if (!s) return { label: 'Sign-in', text: UNAVAILABLE }
  if (s.signedIn) return { label: 'Sign-in', text: 'Signed in.', control: { action: 'sign-out', text: 'Sign out' } }
  if (s.enabled) return { link: { href: apiUrl(signInHref()), text: s.problem ?? 'Sign in with Companion Account' } }
  return { label: 'Sign-in', text: 'Off on this install.' }
}

/** The words a row shows, as one string. The budget counts this, and the screen draws the same parts. */
export function ftueRowText(row: FtueRow): string {
  return [row.label, row.link ? row.link.text : row.text, row.enterCode ? ENTER_CODE_LABEL : undefined, row.account?.text, row.control?.text, row.manualPair ? 'Enter code' : undefined].filter(Boolean).join(' ')
}

interface MemoryReply { enabled?: unknown, reachable?: unknown }
interface HealthReply { model?: unknown, engineLoadState?: unknown, version?: unknown }
interface SignInReply { enabled?: unknown }

async function getJson<T extends object>(fetchFn: typeof fetch, path: string): Promise<T | typeof SIGNED_OUT | null> {
  try {
    const res = await fetchFn(path, { credentials: 'same-origin', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (res.status === 401) return SIGNED_OUT
    if (!res.ok) return null
    const body: unknown = await res.json()
    return typeof body === 'object' && body !== null ? body as T : null
  } catch {
    return null
  }
}

/**
 * Whether there is no Scan server at the address in use: a 404 or 405 from /health says so, as the static public site
 * answers every server path with one. A network failure leaves the answer unknown except on a known static site.
 */
async function serverMissing(fetchFn: typeof fetch, timeoutMs: number): Promise<boolean | null> {
  try {
    const res = await fetchFn(apiUrl('/health'), { credentials: 'same-origin', signal: AbortSignal.timeout(timeoutMs) })
    return missingScanRoute(res.status)
  } catch {
    // The public PWA can start from its cache without a network. Keep the local-only promise the upload path
    // makes there. Never infer a static site from an outage on a previously working Hub.
    return staticScanSite() && serverAnsweredAt(globalThis.location.origin) === null ? true : null
  }
}

/**
 * Whether the site this page is on runs no Scan server: its /health is a 404 or 405 and no Scan server ever answered this
 * phone there (`SERVER_ANSWERED_KEY`). Without the second half, a server whose proxy says 404 while it restarts would
 * read as no server at all. Known static sites stay local offline. A phone app's server is never the page's own site.
 */
export async function siteHasNoServer(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<boolean> {
  if (apiBase() || isNativeShell()) return false
  const origin = globalThis.location?.origin ?? ''
  return serverAnsweredAt(origin) === null && await serverMissing(fetchFn, SITE_CHECK_TIMEOUT_MS) === true
}

/**
 * Hides a control that needs the Scan server when this host has none. A phone app
 * with no server saved says so itself, and is never asked: its own bundle answers
 * /health with index.html. Any answer but a 404 or 405 shows the control again, for a
 * shell whose server the person has just changed. A network failure leaves the
 * control alone except on a known static site.
 */
export async function hideWithoutServer(el: Pick<HTMLElement, 'hidden'> | null, fetchFn: typeof fetch = fetch): Promise<void> {
  if (!el) return
  if (appHasNoServer()) {
    el.hidden = true
    return
  }
  const missing = await serverMissing(fetchFn, FETCH_TIMEOUT_MS)
  if (missing !== null) el.hidden = missing
}

/**
 * Asks the three endpoints in parallel. A failure, a timeout, or a reply with the
 * wrong shape becomes null for that field. Each field is rebuilt from the named
 * keys only. Once sign-in is on, a shell checks the session it stored, and a
 * browser asks /authenticate/whoami whether its cookie still signs in.
 * Only Companion Memory is session-guarded, so only its 401 can be SIGNED_OUT rather than null,
 * and only while sign-in is on: the sign-in reply decides.
 */
export async function fetchFtueSnapshot(fetchFn: typeof fetch = fetch): Promise<FtueSnapshot> {
  const [memory, health, signIn] = await Promise.all([
    getJson<MemoryReply>(fetchFn, apiUrl('/memory/status')),
    getJson<HealthReply>(fetchFn, apiUrl('/health')),
    getJson<SignInReply>(fetchFn, apiUrl('/authenticate/status')),
  ])
  // The other two are not session-guarded, so a 401 from them is no answer, as any failure is.
  const healthBody = health === SIGNED_OUT ? null : health
  const signInBody = signIn === SIGNED_OUT ? null : signIn
  // A 401 from Companion Memory asks for a sign-in only where sign-in is on. Where it is off, the 401 is no answer.
  const memoryNeedsSignIn = memory === SIGNED_OUT && signInBody?.enabled === true
  return {
    memory: memoryNeedsSignIn ? SIGNED_OUT : toMemory(memory === SIGNED_OUT ? null : memory),
    engine: toEngine(healthBody),
    signIn: typeof signInBody?.enabled === 'boolean' ? await toSignIn(signInBody.enabled, fetchFn) : null,
  }
}

async function toSignIn(enabled: boolean, fetchFn: typeof fetch): Promise<SignInStatus> {
  const signedIn = !enabled ? (await accountAfter('off')).state === 'signed-in'
    : isNativeShell() ? await shellSignedIn(fetchFn) : await browserSignedIn(fetchFn)
  return signedIn ? { enabled, signedIn: true } : { enabled }
}

/** Whether this browser's session cookie still signs in at its Scan server. Any failure reads as signed out. */
async function browserSignedIn(fetchFn: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchFn(apiUrl('/authenticate/whoami'), {
      credentials: apiCredentials(),
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    return res.ok
  } catch {
    return false
  }
}

function toMemory(r: MemoryReply | null): MemoryStatus | null {
  if (!r || typeof r.enabled !== 'boolean') return null
  return typeof r.reachable === 'boolean'
    ? { enabled: r.enabled, reachable: r.reachable }
    : { enabled: r.enabled }
}

function toEngine(r: HealthReply | null): EngineStatus | null {
  if (!r || typeof r.model !== 'string') return null
  const state = r.engineLoadState
  if (state !== 'loading' && state !== 'ready' && state !== 'failed') return null
  return typeof r.version === 'string' ? { model: r.model, engineLoadState: state, version: r.version } : { model: r.model, engineLoadState: state }
}

/**
 * Draws the rows into `list`. Text goes in with textContent, and the link is built
 * with setAttribute, so no server string is ever read as HTML.
 */
export function drawFtueRows(list: HTMLElement, rows: FtueRow[]): void {
  if (rows.some((row) => row.control)) ensureShellStyles(list.ownerDocument)
  const items = rows.map((row) => {
    const li = document.createElement('li')
    li.className = 'ftue-row'
    if (row.link) {
      const a = document.createElement('a')
      a.className = 'ftue-signin'
      a.setAttribute('href', row.link.href)
      a.textContent = row.link.text
      if (row.link.text === 'Companion Account') a.setAttribute('aria-label', 'Sign in with Companion Account')
      li.append(a)
      if (row.enterCode) {
        a.setAttribute('aria-label', 'Sign in with Companion Account')
        li.append(enterCodeLink(list.ownerDocument))
      }
      return li
    }
    if (row.label) {
      const label = document.createElement('span')
      label.className = 'ftue-label'
      label.textContent = row.label
      li.append(label)
    }
    // A row that is only a control (the legal notices) has no text to draw.
    if (row.text !== undefined || !row.control) {
      const text = document.createElement('span')
      text.className = 'ftue-text'
      text.textContent = row.text ?? ''
      if (row.account) {
        const a = document.createElement('a')
        a.className = 'ftue-account'
        a.href = row.account.href
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        a.textContent = row.account.text
        openInAppSheet(a)
        // After the sheet's own handler: where it takes the click, no tab is opened here.
        keepRunInNewTab(a)
        text.append(' ', a)
      }
      li.append(text)
    }
    if (row.control?.action === 'scan-qr') {
      li.append(scanPairButton(list.ownerDocument, undefined, row.control.text))
      if (row.manualPair && !headsetGuidance(list.ownerDocument)) {
        const enter = list.ownerDocument.createElement('button')
        enter.type = 'button'
        enter.className = 'cs-btn cs-pair'
        enter.setAttribute('aria-haspopup', 'dialog')
        enter.textContent = 'Enter code'
        enter.addEventListener('click', () => openScanPairDialog({ expectedServer: apiBase() }))
        li.classList.add('ftue-pair-options')
        li.append(enter)
      }
    } else if (row.control) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'cs-btn ftue-control'
      button.dataset['action'] = row.control.action
      if (row.control.action === 'server') button.setAttribute('aria-expanded', 'false')
      else if (row.control.action === 'legal') button.setAttribute('aria-haspopup', 'dialog')
      button.textContent = row.control.text
      li.append(button)
    }
    return li
  })
  list.replaceChildren(...items)
}

/** The rows with nothing fetched: a shell with no server has nothing to ask. */
const NOTHING_ANSWERED: FtueSnapshot = { memory: null, engine: null, signIn: null }

/**
 * Fetches the three endpoints and draws the rows. Never rejects: a failed fetch becomes a row that says so.
 * `problem` replaces the sign-in control's words, after a shell sign-in that did not finish.
 */
export async function renderFtueStatus(
  list: HTMLElement | null,
  fetchFn: typeof fetch = fetch,
  problem?: string,
): Promise<void> {
  if (!list) return
  const shell: ShellServer | undefined = isNativeShell()
    ? { origin: apiBase() || null, phone: isCapacitorShell() && !isGuestLink(list.ownerDocument) }
    : undefined
  let snapshot: FtueSnapshot = { ...NOTHING_ANSWERED }
  const origin = shell ? shell.origin : globalThis.location?.origin
  if (origin) {
    const [read, check, { pair }] = await Promise.all([fetchFtueSnapshot(fetchFn), checkServer(origin, fetchFn), otherSignIns()])
    snapshot = check === 'redirected' ? { ...read, behind: new URL(origin).host } : read
    if (shell && !pair) shell.phone = false
  }
  if (problem && snapshot.signIn?.enabled && !snapshot.signIn.signedIn) snapshot.signIn.problem = problem
  drawFtueRows(list, ftueRows(snapshot, shell, !shell && !isGuestLink(list.ownerDocument)))
  if (snapshot.signIn?.enabled) {
    const entry = pairLink(list.ownerDocument, true)
    const action = list.querySelector('.ftue-signin, [data-action="sign-out"]')
    if (entry && action) action.after(entry)
  }
  const redraw = () => { void renderFtueStatus(list, fetchFn) }
  wireSignIn(list, redraw, snapshot.behind !== undefined)
  wireServerControl(list, redraw)
  wireSignOut(list, redraw)
  list.querySelector('button.ftue-control[data-action="legal"]')?.addEventListener('click', () => { openLegalNotices() })
}

/**
 * In a shell the Server row's control opens the address form under the row, and
 * closes it again. A saved address redraws the rows from the new server.
 */
function wireServerControl(list: HTMLElement, redraw: () => void): void {
  const button = list.querySelector<HTMLButtonElement>('button.ftue-control[data-action="server"]')
  const row = button?.closest('li')
  if (!button || !row) return
  const openLabel = button.textContent
  button.addEventListener('click', () => {
    const open = row.querySelector('form.cs-server-form')
    if (open) {
      open.remove()
      button.textContent = openLabel
      button.setAttribute('aria-expanded', 'false')
      // A retry may have reached a server that was offline when these rows opened.
      redraw()
      return
    }
    // While testing, keep the saved host visible without repeating the earlier failure
    // above a successful retry. The form reports the result for the address being edited.
    const summary = row.querySelector<HTMLElement>('.ftue-text')
    const current = apiBase()
    if (summary && current) summary.textContent = new URL(current).host
    // A shell can also find its server by signing in at the Portal, which lists the person's servers.
    mountServerForm(row, { autofocus: true, onSaved: redraw, portalSignIn: () => { openPortalSignIn({ onChange: redraw }) } })
    button.textContent = 'Cancel'
    button.setAttribute('aria-expanded', 'true')
  })
}

/**
 * In a shell the sign-in control opens the Companion Account screen, which signs in at the
 * Portal with a code (src/ui/portal-sign-in-dialog.ts), and offers the server's own sign-in
 * when the Portal cannot be used. Its href would open the server's page inside the shell,
 * where the session cannot follow. In a browser the href is the server's own sign-in, except
 * `behind` another login: that one shows itself once the page loads again.
 */
function wireSignIn(list: HTMLElement, redraw: () => void, behind: boolean): void {
  const shell = isNativeShell()
  if (!shell && !behind) return
  list.querySelector<HTMLAnchorElement>('a.ftue-signin')?.addEventListener('click', (event) => {
    event.preventDefault()
    if (shell) openPortalSignIn({ onChange: redraw })
    else list.ownerDocument.defaultView?.location.reload()
  })
}

/**
 * The signed-in row's Sign out (GAP-04): a browser ends its server's cookie session, and a
 * shell revokes its Portal sign-in and forgets its tokens (src/shared/sign-out.ts). When the
 * Portal or the server could not be told, a dialog says so.
 */
function wireSignOut(list: HTMLElement, redraw: () => void): void {
  const button = list.querySelector<HTMLButtonElement>('button.ftue-control[data-action="sign-out"]')
  button?.addEventListener('click', async () => {
    button.disabled = true
    const result = await signOut()
    openSignOutResult(result)
    redraw()
  })
}
