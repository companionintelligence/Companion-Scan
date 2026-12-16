/** Account pairing is separate from the editor's QR codes for opening or sharing a Place. */
import { apiBase, apiCredentials, apiUrl, isCapacitorShell, isDesktopShell } from '../shared/api-base.ts'
import { systemBrowser } from '../shared/shell-sign-in.ts'
import { fpButton } from './fp/button.ts'
import { icon } from './icons.ts'
import { openScanPairDialog } from './scan-pair-dialog.ts'
import { openShellDialog } from './shell-dialog.ts'

const PAIR_PAGE = '/pair.html'
const LABEL = 'Sign in another device'
export const ENTER_CODE_LABEL = 'Enter sign-in code'
export const SCAN_QR_LABEL = 'Scan sign-in QR'
/** A phone app's button for the short code (phoneCodeButton). */
export const PHONE_CODE_LABEL = 'Enter code'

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
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'cs-btn cs-pair'
  button.setAttribute('aria-haspopup', 'dialog')
  button.innerHTML = icon('qr', { size: '22px' })
  button.append(label)
  button.addEventListener('click', () => {
    beforeScan?.()
    openScanPairDialog({ scan: true })
  })
  return button
}

/** The phone's Welcome, Settings and server sign-in sheet share this explicit camera action. */
export function phonePairButton(doc: Document, expectedServer?: string, beforeScan?: () => void): HTMLButtonElement | null {
  if (!isCapacitorShell() || isGuestLink(doc)) return null
  // A typed address cannot silently replace the chosen server via a QR code.
  if (expectedServer && apiBase() && expectedServer !== apiBase()) return null
  const entry = fpButton(doc, { label: SCAN_QR_LABEL, icon: 'qr-code', kind: 'secondary', block: true, onClick: () => {
    beforeScan?.()
    openScanPairDialog({ scan: true, expectedServer })
  } })
  entry.setAttribute('aria-haspopup', 'dialog')
  return entry
}

/** A phone with a saved server can use the short code without requesting camera permission. */
export function phoneCodeButton(doc: Document, beforeOpen?: () => void): HTMLButtonElement | null {
  const expectedServer = apiBase()
  if (!expectedServer || !isCapacitorShell() || isGuestLink(doc)) return null
  const entry = fpButton(doc, { label: PHONE_CODE_LABEL, icon: 'keyboard', kind: 'text', block: true, onClick: () => {
    if (apiBase() !== expectedServer) return
    beforeOpen?.()
    openScanPairDialog({ expectedServer })
  } })
  entry.setAttribute('aria-haspopup', 'dialog')
  return entry
}
