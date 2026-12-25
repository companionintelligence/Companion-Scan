/** Account pairing is separate from the editor's QR codes for opening or sharing a Place. */
import { apiBase, apiCredentials, apiUrl, isCapacitorShell, isDesktopShell } from '../shared/api-base.ts'
import { portalTransport } from '../shared/portal-http.ts'
import { systemBrowser } from '../shared/shell-sign-in.ts'
import { fpButton } from './fp/button.ts'
import { icon, lucideIcon } from './icons.ts'
import { headsetGuidance } from './platform-advice.ts'
import { canTryQr, openScanPairDialog } from './scan-pair-dialog.ts'
import { openShellDialog } from './shell-dialog.ts'

const PAIR_PAGE = '/pair.html'
const LABEL = 'Sign in another device'
export const ENTER_CODE_LABEL = 'Enter sign-in code'
export const SCAN_QR_LABEL = 'Scan sign-in QR'
/** A phone app's button for the short code (phoneCodeButton). */
export const PHONE_CODE_LABEL = 'Enter code'

function headsetPairLabel(doc: Document): string {
  return canTryQr(doc) ? 'Enter code or scan QR' : ENTER_CODE_LABEL
}

/** Never offer an account handoff from a guest link, even if this browser also has a cookie. */
export function isGuestLink(doc: Document): boolean {
  return new URLSearchParams(doc.defaultView?.location?.search).has('token')
}

/** The phone reads the code. A desktop app must open its configured HTTPS server in the system browser. */
function pairPage(doc: Document): string | null {
  if (isGuestLink(doc) || isCapacitorShell()) return null
  if (!isDesktopShell()) return PAIR_PAGE
  return apiBase().startsWith('https://') ? apiUrl(PAIR_PAGE) : null
}

/** The static demo and a server with authentication off have no account to pair. */
export async function pairingEnabled(doc: Document): Promise<boolean> {
  const page = pairPage(doc)
  if (!page) return false
  try {
    const status = await fetch(apiUrl('/authenticate/status'), {
      credentials: apiCredentials(), cache: 'no-store', signal: AbortSignal.timeout(8000),
    })
    return status.ok && (await status.json())?.enabled === true && page === pairPage(doc)
  } catch {
    return false
  }
}

/**
 * Whether a phone app can sign in at its server with a QR or a code. Pairing brings no sign-in of the phone's, not even
 * one it holds (installShellSession in ../shared/shell-sign-in.ts), so this asks without one too. A server with its
 * sign-in off has no such route, and a Companion Hub's login answers in its place. No answer says neither, so the choices
 * stay, as they do with no server yet: a QR names its own.
 */
export async function phoneCanPair(): Promise<boolean> {
  const server = apiBase()
  if (!isCapacitorShell() || !server) return true
  try {
    const answer = await portalTransport({ pinned: true, timeoutMs: 8000 })({ url: `${server}/authenticate/pair/status`, method: 'GET' })
    return answer.status === 200 && (answer.body as { enabled?: unknown } | null)?.enabled === true
  } catch {
    return true
  }
}

/** Only used after a positive sign-in status. The destination never inherits a Place, token or query string. */
export function pairLink(doc: Document, compact = false): HTMLElement | null {
  const page = pairPage(doc)
  if (!page) return null
  let entry: HTMLAnchorElement | HTMLButtonElement
  if (isDesktopShell()) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.addEventListener('click', async () => {
      try {
        const open = systemBrowser()
        if (!open || page !== pairPage(doc)) throw new Error()
        await open(page)
      } catch {
        const note = doc.createElement('p')
        note.textContent = 'Could not open the browser. Open your Scan server in a browser and choose Sign in another device.'
        openShellDialog(LABEL, [note], doc)
      }
    })
    entry = button
  } else {
    const link = doc.createElement('a')
    link.href = page
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    entry = link
  }
  entry.className = 'cs-btn cs-pair'
  entry.title = 'Show a sign-in QR code for a phone or headset'
  entry.innerHTML = icon('qr', { size: '22px' })
  if (compact) {
    entry.classList.add('cs-pair-icon')
    entry.setAttribute('aria-label', LABEL)
    const name = doc.createElement('span')
    name.textContent = LABEL
    entry.append(name)
  } else entry.append(LABEL)
  return entry
}

/** A browser receiving a code needs its own cookie. A shell keeps a separate native session. */
export function enterCodeLink(doc: Document): HTMLAnchorElement {
  const link = doc.createElement('a')
  link.className = 'cs-enter-code'
  link.textContent = ENTER_CODE_LABEL
  link.href = PAIR_PAGE + '?enter=1'
  link.rel = 'noreferrer'
  // Keep the receiving browser on its scanner or Place. The ordinary link remains
  // available when the server lacks the browser flow or a new tab was requested.
  link.addEventListener('click', async event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    try {
      const { browserPairOptions } = await import('./browser-pair.ts')
      const options = await browserPairOptions()
      if (options && link.isConnected) {
        const { openBrowserPair } = await import('./browser-pair-dialog.ts')
        openBrowserPair(options)
        return
      }
    } catch { /* Older servers and offline bundles can still open the manual page. */ }
    if (link.isConnected) doc.defaultView?.location.assign(link.href)
  })
  return link
}

/** Explicit phone action. No camera permission is requested while the choices are being drawn. */
export function scanPairButton(doc: Document, beforeScan?: () => void, label = SCAN_QR_LABEL): HTMLButtonElement {
  const headset = headsetGuidance(doc)
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'cs-btn cs-pair'
  button.setAttribute('aria-haspopup', 'dialog')
  button.innerHTML = headset ? lucideIcon('keyboard', { size: '22px' }) : icon('qr', { size: '22px' })
  button.append(headset ? headsetPairLabel(doc) : label)
  button.addEventListener('click', () => {
    beforeScan?.()
    openScanPairDialog({ scan: !headset })
  })
  return button
}

/** A headset can sign in without camera access, including before it has a saved server.
 * Phones retain their separate QR and saved-server code actions. */
export function phonePairChoices(doc: Document, expectedServer?: string, beforeOpen?: () => void): HTMLButtonElement[] {
  if (!isCapacitorShell() || isGuestLink(doc)) return []
  // A typed address cannot silently replace the chosen server via a QR code.
  if (expectedServer && apiBase() && expectedServer !== apiBase()) return []
  const headset = headsetGuidance(doc)
  const entry = fpButton(doc, {
    label: headset ? headsetPairLabel(doc) : SCAN_QR_LABEL, icon: headset ? 'keyboard' : 'qr-code',
    kind: 'secondary', block: true, onClick: () => {
      beforeOpen?.()
      openScanPairDialog({ scan: !headset, expectedServer })
    },
  })
  entry.setAttribute('aria-haspopup', 'dialog')
  const manual = !headset && phoneCodeButton(doc, beforeOpen)
  return manual ? [entry, manual] : [entry]
}

/** Headsets can enter a server and code together. A phone with a saved server needs only the code. */
export function phoneCodeButton(doc: Document, beforeOpen?: () => void): HTMLButtonElement | null {
  const expectedServer = apiBase()
  const headset = headsetGuidance(doc)
  if (!isCapacitorShell() || isGuestLink(doc) || (!expectedServer && !headset)) return null
  const entry = fpButton(doc, { label: headset ? headsetPairLabel(doc) : PHONE_CODE_LABEL, icon: 'keyboard', kind: 'text', block: true, onClick: () => {
    if (apiBase() !== expectedServer) return
    beforeOpen?.()
    openScanPairDialog({ expectedServer })
  } })
  entry.setAttribute('aria-haspopup', 'dialog')
  return entry
}
