/**
 * "Scan with a phone", in Add a room: the link a phone opens to scan into this Place, its code behind a button
 * of its own, and what the phone needs. The link and what is said of it are ./device-link.ts's rules (`phoneScan`); the
 * code and the copy button are the viewer's (viewer.ts, `buildQrDisclosure` and `bindCopyLink`), passed in.
 * Styles: `.scanner-share` in public/styles/app.css.
 */
import type { AddressReach } from '../agents/agent-setup.ts'
import type { PhoneScan } from './device-link.ts'

export const SCAN_ADDRESS_ON_THIS_COMPUTER =
  "This address works only on this computer. To get a code a phone can use, open the editor at the server's network or tailnet address."

export interface ScannerShareParts {
  /** A code kept behind its own button. `caption` is what it says under it; null for the share codes' own words. */
  qr: (url: string, caption: string | null) => { button: HTMLElement; panel: HTMLElement }
  /** Copies `url`. `secret` is whether it holds a key, so a field for a copy by hand is drawn blurred. */
  copy: (button: HTMLButtonElement, url: string, secret: boolean) => void
}

/** Draws the block into `target`, which is emptied first. */
export function drawScannerShare(target: HTMLElement, scan: PhoneScan, reach: AddressReach, parts: ScannerShareParts): void {
  const doc = target.ownerDocument
  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag)
    node.className = className
    node.textContent = text
    return node
  }
  // A loopback address means the phone itself: its code would lead nowhere.
  const unreachable = reach === 'this-computer'
  const block = element('div', 'scanner-share')
  const head = element('div', 'scanner-share-head')
  const note = element('small', '', unreachable ? SCAN_ADDRESS_ON_THIS_COMPUTER : scan.text)
  note.dataset['tone'] = unreachable ? 'check' : scan.tone
  head.title = scan.url
  head.append(element('span', '', 'Scan with a phone'), note)
  const actions = element('div', 'ed-wrap')
  const code = parts.qr(scan.url, scan.caption)
  code.button.className = 'ed-btn is-fill is-small'
  const copy = element('button', 'ed-btn is-line is-small', 'Copy')
  copy.type = 'button'
  parts.copy(copy, scan.url, scan.holdsKey)
  if (!unreachable) actions.append(code.button)
  actions.append(copy)
  block.append(head, actions, code.panel)
  target.replaceChildren(block)
}
