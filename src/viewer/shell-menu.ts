/**
 * What the editor adds inside a native shell (Android, iOS and desktop): the way back
 * to scanning, which a browser has as Back, the Scan server it talks to, in the Account menu, a prompt for one when none is set, and
 * Companion Account sign-in: at the Portal with a code (src/ui/portal-sign-in-dialog.ts),
 * or at the server through the system browser.
 *
 * The hosted editor has none of this. More help (src/ui/help-page.ts), in the Help menu,
 * is on every target. The hosted editor's server is the origin that served it.
 * A shell has no server of its own, so the person's own Scan server (on their
 * Companion Hub, say) is set here or on the scanner's first-run screen, and kept on
 * the device by src/shared/api-base.ts.
 */
import { apiBase, isNativeShell } from '../shared/api-base.ts'
import { leavePage } from '../shared/portal-session.ts'
import { initShellSignIn } from '../shared/shell-sign-in.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { openHelp } from '../ui/help-page.ts'
import { ACCOUNT_MANAGEMENT_URL, openInAppSheet, openLegalNotices, PRIVACY_POLICY_URL } from '../ui/legal-notices.ts'
import { openPortalSignIn, resumePortalSignIn, type PortalSignInOptions } from '../ui/portal-sign-in-dialog.ts'
import { openServerDialog } from '../ui/server-setting.ts'
import { ensureShellStyles } from '../ui/shell-dialog.ts'

/** How long a successful test stays on screen before the editor reloads from the new server. */
const RELOAD_AFTER_MS = 900

/** With no server set, in the Account menu and in the view, where nothing can open (showWorldLoadFailure in ./viewer.ts). */
export const NO_SERVER_COPY = {
  title: 'No Scan server set',
  body: 'Places and scans live on one.',
  set: 'Set a Scan server',
} as const

/**
 * Opens the server dialog. A saved address reloads the page when the dialog closes,
 * because everything on screen was read from the old server (or from none). A server
 * that answered closes the dialog by itself. The locar viewer (src/ar/locar-viewer.ts)
 * uses it too.
 */
export function changeServer(): void {
  const previous = apiBase()
  let saved = false
  const dialog = openServerDialog({
    onSaved: (_origin, check) => {
      saved = true
      if (check === 'ok') setTimeout(() => dialog.close(), RELOAD_AFTER_MS)
    },
    // The Portal can name the server instead. Once a sign-in there has changed anything and its screen is closed, the
    // editor reloads from it.
    portalSignIn: () => {
      openPortalSignIn(reloadAfter(() => {
        saved = true
        dialog.close()
      }))
    },
  })
  dialog.addEventListener('close', () => {
    // Saving takes effect before /health answers. Closing during that check must not leave
    // the previous server's Place open while further requests already go to the new one.
    if (saved || apiBase() !== previous) location.reload()
  })
}

/**
 * The Companion Account screen's callbacks for the editor: a sign-in, a server found or a sign-out changes what the
 * editor may read, so once the screen closes after one, `reload` runs (by default, the page reloads).
 */
function reloadAfter(reload: () => void = () => location.reload()): PortalSignInOptions {
  let changed = false
  return {
    onChange: () => { changed = true },
    onClose: () => { if (changed) reload() },
  }
}

/**
 * Opens the Companion Account screen because the server asks for a sign-in. The editor reloads after one, as it does from
 * the account chip. A page with edits to save passes `stay`, which runs in place of that, unless the app has another server
 * by then: what is on screen came from the one before.
 */
export function signInToServer(stay?: () => void): void {
  const server = apiBase()
  openPortalSignIn(reloadAfter(() => (stay && apiBase() === server ? stay() : location.reload())))
}

/** An entry of a top bar menu, which closes with the press. */
function menuEntry<T extends HTMLElement>(entry: T): T {
  entry.addEventListener('click', () => entry.closest('details')?.removeAttribute('open'))
  return entry
}

function menuButton(doc: Document, id: string, title: string, onClick: () => void): HTMLButtonElement {
  const item = menuEntry(h(doc, 'button', 'ed-btn is-text is-wide', { type: 'button', id }, [title]))
  item.addEventListener('click', onClick)
  return item
}

function menuLink(doc: Document, id: string, title: string, href: string): HTMLAnchorElement {
  const item = menuEntry(h(doc, 'a', 'ed-btn is-text is-wide', { id, href, target: '_blank', rel: 'noopener noreferrer' }, [title]))
  openInAppSheet(item)
  return item
}

/** The account chip's words after the server's own sign-in fails. */
export const CHIP_FAILED = 'Sign-in failed. Try again.'

/**
 * In a shell the account chip opens the Companion Account screen (src/ui/portal-sign-in-dialog.ts):
 * signed in, who as, with Sign out; signed out, the Portal sign-in with a code, which also finds
 * the person's Scan server, and the server's own sign-in in the system browser as the way in for a
 * server typed in (src/shared/shell-sign-in.ts). Its href would load the server's sign-in page
 * inside the app, where the session cannot follow. A finished sign-in or a sign-out reloads the
 * editor, which then reads everything with the session it has. A server with sign-in off has no
 * chip: viewer.ts removes it when /authenticate/whoami is a 404, unless the app holds an account for that server.
 */
function wireAccountChip(doc: Document): void {
  const chip = doc.getElementById('account-chip')
  chip?.addEventListener('click', (event) => {
    event.preventDefault()
    openPortalSignIn({ account: chip.dataset['account'] ?? null, ...reloadAfter() })
  })
  void initShellSignIn((signedIn) => {
    if (signedIn) location.reload()
    else if (chip) chip.textContent = CHIP_FAILED
  })
  // A code the page before this one was showing (the app was reloaded while the person approved it) is taken up again.
  resumePortalSignIn(reloadAfter())
}

/**
 * Where the way back to scanning goes, and whether the page may be left: `leave` with nothing to ask about, `answered` when
 * the person was asked and said yes, `stay` when they said no. The editor gives both as they stand at the press.
 */
export interface ScanAgain {
  href: () => string
  mayLeave: () => Promise<'leave' | 'answered' | 'stay'>
}

/**
 * Puts the way back to scanning first in the top bar, in place of the logo. A shell has no address bar and an iPhone or
 * iPad no Back button, so without it the editor is a dead end.
 */
function addScanLink(doc: Document, again: ScanAgain): void {
  const link = h(doc, 'a', 'ed-btn is-quiet', { id: 'shell-scan-link', href: '/', title: 'Back to scanning', 'aria-label': 'Scan: back to scanning' }, [
    iconEl(doc, 'chevron-left'), h(doc, 'span', 'ed-bar-word', {}, ['Scan']),
  ])
  // The person has answered, so the page's own question about leaving (viewer.ts) isn't asked on top of this one. A window
  // runs these in the order they were added, whatever their phase, and the editor mounts this menu before it adds its own.
  let answered = false
  doc.defaultView?.addEventListener('beforeunload', (leaving) => {
    if (answered) leaving.stopImmediatePropagation()
    answered = false
  })
  link.addEventListener('click', async (event) => {
    // The editor may wait for a save first, so the page goes by itself afterwards. Until then a second press does nothing.
    event.preventDefault()
    if (link.getAttribute('aria-busy') === 'true') return
    link.setAttribute('aria-busy', 'true')
    const answer = await again.mayLeave().finally(() => link.removeAttribute('aria-busy'))
    if (answer === 'stay') return
    const href = again.href()
    leavePage(() => {
      answered = answer === 'answered'
      location.assign(href)
    })
  })
  const bar = doc.getElementById('bar-place')
  bar?.querySelector('.editor-symbol')?.remove()
  bar?.prepend(link)
}

/**
 * Adds the shell's way back to scanning and its entries to the Account menu and asks for a server straight away
 * when none is set, since the editor can show nothing without one. Outside a shell
 * it only wires More help. `askForServer: false` is the view of a splat made on the phone
 * (./solved-splat.ts), the one thing the editor shows without a server.
 */
export function mountShellMenu(doc: Document = document, { askForServer = true, scanAgain }: { askForServer?: boolean, scanAgain?: ScanAgain } = {}): void {
  menuEntry(doc.getElementById('editor-help-link')!).addEventListener('click', () => { openHelp('editor', doc) })
  if (!isNativeShell()) return
  ensureShellStyles(doc)
  if (scanAgain) addScanLink(doc, scanAgain)
  // The shells' WebViews have no WebXR, so the WebXR scanner would only explain that it cannot
  // start.
  doc.getElementById('webxr-link')?.remove()
  const origin = apiBase()
  doc.querySelector('#account-menu .ed-menu')?.append(
    h(doc, 'hr'),
    h(doc, 'p', 'ed-say', {}, [origin ? `Scan server: ${new URL(origin).host}` : `${NO_SERVER_COPY.title}. ${NO_SERVER_COPY.body}`]),
    menuButton(doc, 'shell-server-link', origin ? 'Change the Scan server' : NO_SERVER_COPY.set, changeServer),
    h(doc, 'hr'),
    menuLink(doc, 'shell-privacy-link', 'Privacy policy', PRIVACY_POLICY_URL),
    menuLink(doc, 'shell-account-delete-link', 'Manage or delete your account', ACCOUNT_MANAGEMENT_URL),
    menuButton(doc, 'shell-legal-link', 'Legal notices', () => { openLegalNotices() }),
  )
  wireAccountChip(doc)
  if (askForServer && !apiBase()) changeServer()
}
