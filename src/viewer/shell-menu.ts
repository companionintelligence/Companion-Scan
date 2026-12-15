/**
 * What the editor adds inside a native shell (Android, iOS and desktop): the Scan
 * server it talks to, in the Navigate menu, a prompt for one when none is set, and
 * Companion Account sign-in: at the Portal with a code (src/ui/portal-sign-in-dialog.ts),
 * or at the server through the system browser.
 *
 * The hosted editor draws none of this but Help (src/ui/help-page.ts), the menu's last
 * entry on every target. Its server is the origin that served it.
 * A shell has no server of its own, so the person's own Scan server (on their
 * Companion Hub, say) is set here or on the scanner's first-run screen, and kept on
 * the device by src/shared/api-base.ts.
 */
import { apiBase, isDesktopShell, isNativeShell } from '../shared/api-base.ts'
import { relabelScanEntryForDesktop } from './desktop-nav.ts'
import { initShellSignIn } from '../shared/shell-sign-in.ts'
import { openHelp } from '../ui/help-page.ts'
import { ACCOUNT_MANAGEMENT_URL, openInAppSheet, openLegalNotices, PRIVACY_POLICY_URL } from '../ui/legal-notices.ts'
import { openPortalSignIn, resumePortalSignIn, type PortalSignInOptions } from '../ui/portal-sign-in-dialog.ts'
import { openServerDialog } from '../ui/server-setting.ts'
import { ensureShellStyles } from '../ui/shell-dialog.ts'

/** How long a successful test stays on screen before the editor reloads from the new server. */
const RELOAD_AFTER_MS = 900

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

/** A Navigate menu entry drawn as a button: the menu's other entries are links. */
function menuButton(doc: Document, id: string, title: string, detail: string, onClick: () => void): HTMLButtonElement {
  const item = doc.createElement('button')
  item.type = 'button'
  item.id = id
  // A button takes the browser's font unless told otherwise (.workspace-menu-button sets it).
  item.className = 'workspace-menu-link workspace-menu-button'
  const name = doc.createElement('span')
  name.textContent = title
  const small = doc.createElement('small')
  small.textContent = detail
  item.append(name, small)
  item.addEventListener('click', () => {
    doc.getElementById('workspace-menu')?.removeAttribute('open')
    onClick()
  })
  return item
}

function menuLink(doc: Document, id: string, title: string, detail: string, href: string): HTMLAnchorElement {
  const item = doc.createElement('a')
  item.id = id
  item.className = 'workspace-menu-link'
  item.href = href
  item.target = '_blank'
  item.rel = 'noopener noreferrer'
  const name = doc.createElement('span')
  name.textContent = title
  const small = doc.createElement('small')
  small.textContent = detail
  item.append(name, small)
  item.addEventListener('click', () => {
    doc.getElementById('workspace-menu')?.removeAttribute('open')
  })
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
 * chip: viewer.ts removes it when /authenticate/whoami is a 404.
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

/** Help (src/ui/help-page.ts): the last entry above the account, on every target, the hosted editor's too (G2). */
function addHelpEntry(doc: Document): void {
  const panel = doc.querySelector('#workspace-menu .workspace-menu-panel')
  if (!panel) return
  panel.insertBefore(
    menuButton(doc, 'editor-help-link', 'Help', 'Scanning, signing in, and the controls.', () => { openHelp('editor', doc) }),
    panel.querySelector('.workspace-menu-divider'),
  )
}

/**
 * Adds the shell's entries to the Navigate menu, and asks for a server straight away
 * when none is set, since the editor can show nothing without one. Outside a shell
 * it adds Help alone. `askForServer: false` is the view of a splat made on the phone
 * (./solved-splat.ts), the one thing the editor shows without a server.
 */
export function mountShellMenu(doc: Document = document, { askForServer = true }: { askForServer?: boolean } = {}): void {
  if (!isNativeShell()) {
    addHelpEntry(doc)
    return
  }
  ensureShellStyles(doc)
  // The shells' WebViews have no WebXR, so the WebXR scanner would only explain that it cannot
  // start. Removed rather than hidden: the menu's links are display: grid, which beats `hidden`.
  doc.getElementById('webxr-link')?.remove()
  // A computer cannot walk a room, so in the desktop app the scanner entry says what it can do there (FN-019).
  if (isDesktopShell()) relabelScanEntryForDesktop(doc)
  const panel = doc.querySelector('#workspace-menu .workspace-menu-panel')
  if (panel) {
    const divider = panel.querySelector('.workspace-menu-divider')
    const origin = apiBase()
    panel.insertBefore(
      menuButton(doc, 'shell-server-link', 'Scan server', origin ? new URL(origin).host : 'None set. Places and scans live on one.', changeServer),
      divider,
    )
    for (const item of [
      menuLink(doc, 'shell-privacy-link', 'Privacy policy', 'Camera, audio and location handling.', PRIVACY_POLICY_URL),
      menuLink(doc, 'shell-account-delete-link', 'Account & deletion', 'Manage or delete your Companion Account.', ACCOUNT_MANAGEMENT_URL),
      menuButton(doc, 'shell-legal-link', 'Legal notices', 'Licences for the software in this app.', () => { openLegalNotices() }),
    ]) {
      panel.insertBefore(item, divider)
    }
  }
  addHelpEntry(doc)
  wireAccountChip(doc)
  if (askForServer && !apiBase()) changeServer()
}
