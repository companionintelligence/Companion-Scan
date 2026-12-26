/**
 * The scanner's account, as the Scan server in use and the Companion Portal sign-in say it ({@link accountState}). The
 * walk's Account item went with the rail (docs/factory/29-footprint-redesign/0008): Account is in Settings (0005), which
 * reads it here (readAccountState), and Home has no account chip (0004). What stays is the state the page keeps on its
 * `<body data-account>`, read again after every sign-in, sign-out and new server, which Help reads to say where to sign
 * in, or that there is nothing to sign in to (signInOffered in ./help-page.ts).
 *
 * Read-only: whoami is asked, never answered by dropping a token.
 */
import { apiBase, apiCredentials, apiUrl, isNativeShell, SCAN_SERVER_CHANGE_EVENT, shellSessionReady } from '../shared/api-base.ts'
import { pairingEnabled, pairLink } from './pair-entry.ts'
import { loadPortalSession, portalSession } from '../shared/portal-session.ts'

/** The `<body>` data key the state is kept under: `data-account`. Help reads it as SCANNER_ACCOUNT_DATA (./help-page.ts). */
export const ACCOUNT_STATE_DATA = 'account'

/** What /authenticate/whoami said: who, signed out (401 or 403), sign-in off or no server (404), or no answer (null). */
export type WhoAmI = { account: string | null } | 'signed-out' | 'off' | null

export interface AccountFacts {
  /** A native shell, where the Portal sign-in with a code is offered. */
  shell: boolean
  whoami: WhoAmI
  /** The Scan server in use, as an origin. Empty for none set, and in a browser. */
  server: string
  /** The Companion Portal sign-in the shell holds: who, and the Scan server it found (null for none). */
  portal: { account: string | null; scan: string | null } | null
}

export type AccountState =
  | { state: 'hidden' }
  | { state: 'signed-out' }
  | { state: 'signed-in'; account: string | null }
  | { state: 'no-server'; account: string | null }

/**
 * The account, in the account screen's terms. whoami decides first, as the first-run row and the editor's chip
 * decide (src/ui/ftue-status.ts, src/viewer/viewer.ts). It answers for what this page sends the server in use: in a
 * shell the server's own session, or else the Portal's token where the Portal sign-in is for that server
 * (shellSessionToken in src/shared/api-base.ts). So an account it names is signed in, under its name, and a refusal
 * (401 or 403) is signed out, though the device holds a Portal sign-in: one that found another server, none, or a
 * server that does not take its token. The account screen a shell opens then still shows that sign-in, and offers the
 * server's own. Sign-in off at the server (404) is hidden: nothing to sign in to, as the editor removes its chip.
 *
 * One sign-in counts there all the same: a shell's Portal sign-in for the very server in use. Its token goes with every
 * request to that server, and a Companion Hub's login in front of the server lets the app in by it
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). So the person sees whose it is, and can end it.
 *
 * Only where whoami gave no answer, or a shell has no server set to ask, does a shell show the Portal sign-in it holds:
 * signed in, or no Scan server found when the sign-in found none.
 */
export function accountState({ shell, whoami, server, portal }: AccountFacts): AccountState {
  if (typeof whoami === 'object' && whoami !== null) return { state: 'signed-in', account: whoami.account }
  if (whoami === 'signed-out') return { state: 'signed-out' }
  if (whoami === 'off') return shell && portal?.scan && portal.scan === server ? { state: 'signed-in', account: portal.account } : { state: 'hidden' }
  // A browser signs in at its own server. With no server, or no answer, there is nothing to offer.
  if (!shell) return { state: 'hidden' }
  if (portal) return portal.scan === null ? { state: 'no-server', account: portal.account } : { state: 'signed-in', account: portal.account }
  // A shell signs in at the Portal, which finds the server: offered with no server set, or one that did not answer.
  return { state: 'signed-out' }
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

/** The account, once whoami has answered `whoami`: a shell may hold a Portal sign-in besides ({@link accountState}). Never rejects. */
export async function accountAfter(whoami: WhoAmI): Promise<AccountState> {
  const shell = isNativeShell()
  let portal: AccountFacts['portal'] = null
  if (shell) {
    await loadPortalSession()
    const session = portalSession()
    if (session) portal = { account: session.account ?? null, scan: session.scan }
  }
  return accountState({ shell, whoami, server: apiBase(), portal })
}

/** Reads the account: whoami, and in a shell the Portal sign-in it holds. Never rejects. */
export async function readAccountState(fetchFn?: typeof fetch): Promise<AccountState> {
  return accountAfter(await readWhoAmI(fetchFn))
}

/** The part of the page the state is kept on: enough for a test to pass a stand-in. */
export interface AccountDocument {
  body: { dataset: DOMStringMap } | null
}

/** Keeps `chip`'s state on the page's `<body data-account>`, for Help. A page with no body yet is left alone. */
export function keepAccountState(doc: AccountDocument, chip: AccountState): void {
  if (doc.body) doc.body.dataset[ACCOUNT_STATE_DATA] = chip.state
}

/** Each refresh's number: an answer that comes after a newer refresh began is not kept. */
let refreshes = 0

/** Reads the account again and keeps its state. Never rejects. */
export async function refreshAccountState(doc: AccountDocument = document, fetchFn?: typeof fetch): Promise<void> {
  const mine = ++refreshes
  const chip = await readAccountState(fetchFn)
  if (mine !== refreshes) return
  keepAccountState(doc, chip)

  // Home's shortcut belongs beside Settings. Keep it out of the walk, the static demo and guest links.
  if (!('getElementById' in doc)) return
  const page = doc as Document
  const bar = page.getElementById('home-topbar')
  page.getElementById('start-pair')?.remove()
  if (!bar || chip.state === 'hidden') return
  let pair: HTMLElement | null = null
  if (chip.state === 'signed-out' && !isNativeShell()) {
    // A signed-out browser can receive a grant before asking for XR or camera permissions.
    const { browserPairOptions } = await import('./browser-pair.ts')
    const options = await browserPairOptions()
    if (options) {
      const { browserPairButton } = await import('./browser-pair-dialog.ts')
      pair = browserPairButton(options, true)
    }
  } else if (await pairingEnabled(page)) {
    pair = pairLink(page, true)
  }
  if (mine !== refreshes || !pair || !bar.isConnected) return
  pair.id = 'start-pair'
  bar.insertBefore(pair, bar.lastElementChild)
}

/**
 * Reads the account and reads it again for a new Scan server. Called near the top of main(), so Help knows it on the
 * devices where the boot gives up, as the onboarding does.
 */
export function watchAccountState(doc: AccountDocument = document): void {
  globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, () => { void refreshAccountState(doc) })
  void refreshAccountState(doc)
}
