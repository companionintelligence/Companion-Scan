/**
 * The scanner's way in to the Companion Account screen (./portal-sign-in-dialog.ts), as the editor's account chip is
 * (src/viewer/shell-menu.ts): a chip at the top left of the start screen, and Account in the More sheet. Before them a
 * scanner reached sign-in only through the first-run rows, on the second onboarding step, which opens on the first run
 * or from the help button, so someone who skipped onboarding was shown no way to sign in (GAP-05).
 *
 * Both say what the account screen says: not signed in; signed in, as whom; or signed in at the Portal with no Scan
 * server found for the sign-in ({@link accountState}, with the screen's own words). The start screen has no word to
 * spare (tests/support/startup-budget.ts, WORDS_BEFORE_CAMERA_MAX, and the shell's pinned count), so the chip there is
 * an icon: its colour and shape show the state (an outline, a filled figure, an amber dot), and its words are its
 * accessible name and its tooltip. The More sheet's item shows them under its caption.
 *
 * A browser signs in on its own Scan server's page (signInHref, as the first-run row does), and opens the account
 * screen once signed in, to sign out. A native shell opens the account screen in every state: signed out, that is the
 * Portal sign-in with a code, which also finds the person's Scan server, so a shell offers it with no server set too.
 * Where the server in use has sign-in off (/authenticate/whoami is a 404), there is nothing to sign in to there, and
 * both are hidden, as the editor removes its chip; a Portal sign-in held then is still on the account screen that the
 * Server row's "Sign in to find it" opens.
 *
 * Read-only: whoami is asked, never answered by dropping a token. The person's name goes into the page with
 * textContent and setAttribute only.
 */
import { apiBase, apiCredentials, apiUrl, isNativeShell, SCAN_SERVER_CHANGE_EVENT, shellSessionReady } from '../shared/api-base.ts'
import { loadPortalSession, portalSession } from '../shared/portal-session.ts'
import { signInHref } from '../shared/sign-in-link.ts'
import { NO_SCAN_SERVER_TEXT, openPortalSignIn, signedInText } from './portal-sign-in-dialog.ts'

/** The start screen's chip and the More sheet's item (index.html). */
export const ACCOUNT_CHIP_ID = 'start-account-chip'
export const ACCOUNT_ITEM_ID = 'account-rail-btn'

/** What /authenticate/whoami said: who, signed out (401 or 403), sign-in off or no server (404), or no answer (null). */
export type WhoAmI = { account: string | null } | 'signed-out' | 'off' | null

export interface AccountFacts {
  /** A native shell, where the Portal sign-in with a code is offered. */
  shell: boolean
  whoami: WhoAmI
  /** The Companion Portal sign-in the shell holds: who, and the Scan server it found (null for none). */
  portal: { account: string | null; scan: string | null } | null
}

export type AccountState =
  | { state: 'hidden' }
  | { state: 'signed-out' }
  | { state: 'signed-in'; account: string | null }
  | { state: 'no-server'; account: string | null }

/**
 * What the chip says, in the account screen's terms. whoami decides first, as the first-run row and the editor's chip
 * decide (src/ui/ftue-status.ts, src/viewer/viewer.ts). It answers for what this page sends the server in use: in a
 * shell the server's own session, or else the Portal's token where the Portal sign-in is for that server
 * (shellSessionToken in src/shared/api-base.ts). So an account it names is signed in, under its name, and a refusal
 * (401 or 403) is signed out, though the device holds a Portal sign-in: one that found another server, none, or a
 * server that does not take its token. The account screen a shell opens then still shows that sign-in, and offers the
 * server's own. Sign-in off at the server (404) hides both controls, as the editor removes its chip.
 *
 * Only where whoami gave no answer, or a shell has no server set to ask, does a shell show the Portal sign-in it holds:
 * signed in, or no Scan server found when the sign-in found none.
 */
export function accountState({ shell, whoami, portal }: AccountFacts): AccountState {
  if (typeof whoami === 'object' && whoami !== null) return { state: 'signed-in', account: whoami.account }
  if (whoami === 'signed-out') return { state: 'signed-out' }
  if (whoami === 'off') return { state: 'hidden' }
  // A browser signs in at its own server. With no server, or no answer, there is nothing to offer.
  if (!shell) return { state: 'hidden' }
  if (portal) return portal.scan === null ? { state: 'no-server', account: portal.account } : { state: 'signed-in', account: portal.account }
  // A shell signs in at the Portal, which finds the server: offered with no server set, or one that did not answer.
  return { state: 'signed-out' }
}

/** The account screen's own lines for the state: who is signed in, and that no Scan server was found when none was. */
export function accountSummary(chip: AccountState): string {
  switch (chip.state) {
    case 'signed-in': return signedInText(chip.account)
    case 'no-server': return `${signedInText(chip.account)} ${NO_SCAN_SERVER_TEXT}`
    default: return 'Not signed in.'
  }
}

/** The start-screen chip's accessible name and tooltip: its only words. */
export function chipLabel(chip: AccountState): string {
  return `Companion Account: ${accountSummary(chip)}`
}

/** The More sheet's Account item: its accessible name, and the short state under its caption. */
export function itemText(chip: AccountState): { label: string; state: string } {
  const state = chip.state === 'signed-in' ? chip.account ?? 'Signed in'
    : chip.state === 'no-server' ? 'No server'
    : 'Sign in'
  return { label: `Account: ${accountSummary(chip)}`, state }
}

const WHOAMI_TIMEOUT_MS = 8_000

/** The account whoami names: the person's name, else their email. */
function nameIn(body: unknown): string | null {
  const reply = body as { name?: unknown; email?: unknown } | null
  if (typeof reply?.name === 'string' && reply.name.trim()) return reply.name.trim()
  if (typeof reply?.email === 'string' && reply.email.trim()) return reply.email.trim()
  return null
}

/**
 * Asks the Scan server who this page is signed in as. A browser sends its cookie. A shell sends no cookie, and its
 * session goes as a Bearer header, added by the shell's fetch to every request to its server (installShellSession in
 * src/shared/shell-sign-in.ts, the one place besides api-base.ts and url-token.ts that reads the session:
 * tests/unit/node/url_token.test.ts). The stores are read first, so the timeout is the server's alone. A shell with no
 * server set asks nobody: its own origin is the app.
 */
export async function readWhoAmI(fetchFn: typeof fetch = fetch): Promise<WhoAmI> {
  const shell = isNativeShell()
  if (shell && !apiBase()) return null
  try {
    if (shell) await shellSessionReady()
    const res = await fetchFn(apiUrl('/authenticate/whoami'), {
      credentials: shell ? 'omit' : apiCredentials(),
      cache: 'no-store',
      signal: AbortSignal.timeout(WHOAMI_TIMEOUT_MS),
    })
    if (res.status === 404) return 'off'
    if (res.status === 401 || res.status === 403) return 'signed-out'
    if (!res.ok) return null
    return { account: nameIn(await res.json()) }
  } catch {
    return null
  }
}

/** Reads what the chip says: whoami, and in a shell the Portal sign-in it holds. Never rejects. */
export async function readAccountState(fetchFn?: typeof fetch): Promise<AccountState> {
  const shell = isNativeShell()
  let portal: AccountFacts['portal'] = null
  if (shell) {
    await loadPortalSession()
    const session = portalSession()
    if (session) portal = { account: session.account ?? null, scan: session.scan }
  }
  return accountState({ shell, whoami: await readWhoAmI(fetchFn), portal })
}

/** The parts of the page the controls are drawn into: enough for a test to pass a stand-in. */
interface ControlElement {
  /** The DOM's `hidden` can also be `'until-found'`; this file only ever sets true or false. */
  hidden: boolean | string
  dataset: DOMStringMap
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  querySelector(selector: string): { textContent: string | null } | null
}
export interface AccountDocument {
  getElementById(id: string): ControlElement | null
}

/**
 * Whether a click opens the account screen. A browser that is not signed in goes to its server's sign-in page
 * instead ({@link openAccount}).
 */
export function opensAccountScreen(chip: AccountState): boolean {
  return isNativeShell() || chip.state === 'signed-in'
}

/** Says a click opens a dialog only when it does: a browser that is not signed in goes to another page. */
function markPopup(control: ControlElement, chip: AccountState): void {
  if (opensAccountScreen(chip)) control.setAttribute('aria-haspopup', 'dialog')
  else control.removeAttribute('aria-haspopup')
}

/** Draws `chip` into the start-screen chip and the More sheet's item. A page without them is left alone. */
export function drawAccountControls(doc: AccountDocument, chip: AccountState): void {
  const hidden = chip.state === 'hidden'
  const start = doc.getElementById(ACCOUNT_CHIP_ID)
  if (start) {
    start.hidden = hidden
    start.dataset['state'] = chip.state
    // The chip's only words: the start screen's budget has none left for it (see the top of this file).
    start.setAttribute('aria-label', chipLabel(chip))
    start.setAttribute('title', chipLabel(chip))
    markPopup(start, chip)
  }
  const item = doc.getElementById(ACCOUNT_ITEM_ID)
  if (item) {
    const text = itemText(chip)
    item.hidden = hidden
    item.dataset['state'] = chip.state
    item.setAttribute('aria-label', text.label)
    item.setAttribute('title', text.label)
    markPopup(item, chip)
    const state = item.querySelector('.rail-state')
    if (state) state.textContent = text.state
  }
}

/** What the controls last drew, for their clicks. */
let shown: AccountState = { state: 'hidden' }
/** Each refresh's number: an answer that comes after a newer refresh began is not drawn. */
let refreshes = 0

/** Reads the account again and redraws both controls. Never rejects. */
export async function refreshAccountControls(doc: Document = document, fetchFn?: typeof fetch): Promise<void> {
  const mine = ++refreshes
  const chip = await readAccountState(fetchFn)
  if (mine !== refreshes) return
  shown = chip
  drawAccountControls(doc, chip)
}

/**
 * Opens the account screen for `chip`, and reads the account again once it closes: a sign-in, a server found or a
 * sign-out changes what the controls say. A browser that is not signed in goes to its server's sign-in page instead,
 * which brings it back to the scanner.
 */
export function openAccount(chip: AccountState, doc: Document = document): void {
  if (!opensAccountScreen(chip)) {
    doc.defaultView?.location.assign(apiUrl(signInHref(doc.defaultView.location.search)))
    return
  }
  const dialog = openPortalSignIn({ ...accountScreenOptions(chip), doc })
  dialog.addEventListener('close', () => { void refreshAccountControls(doc) }, { once: true })
}

/**
 * What the account screen is opened with for `chip`: the name the chip gave, and whether it said signed in. Signed out,
 * it gives neither, and the screen shows the Portal sign-in the device holds, if any (accountStep in
 * ./portal-sign-in-dialog.ts), with the server's own sign-in beside it.
 */
export function accountScreenOptions(chip: AccountState): { account: string | null; signedIn: boolean } {
  return {
    account: chip.state === 'signed-in' || chip.state === 'no-server' ? chip.account : null,
    signedIn: chip.state === 'signed-in',
  }
}

/**
 * Wires the start-screen chip and the More sheet's Account item, and draws them. Called near the top of main(), so
 * both work on the devices where the boot gives up, as the onboarding does. A new Scan server is asked again.
 */
export function mountAccountControls(doc: Document = document): void {
  for (const id of [ACCOUNT_CHIP_ID, ACCOUNT_ITEM_ID]) {
    doc.getElementById(id)?.addEventListener('click', () => { openAccount(shown, doc) })
  }
  globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, () => { void refreshAccountControls(doc) })
  void refreshAccountControls(doc)
}
