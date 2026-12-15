/**
 * The small dialogs and controls the native shells add to the scanner and the
 * editor: the Scan server address (src/ui/server-setting.ts), the legal
 * notices (src/ui/legal-notices.ts) and the Companion Account screen
 * (src/ui/portal-sign-in-dialog.ts).
 *
 * The hosted web app draws only the account screen, to sign out. Their styles are
 * in public/styles/app.css, shared by the two pages: they use the CI design tokens
 * (--background, --card, --primary), and every rule is scoped to a `cs-` class, so
 * nothing there can restyle the page around it.
 */

import { publishVisibleViewport } from './keyboard.ts'
import { showDialog } from './top-layer.ts'

/** Kept so shells that still call it compile; the styles now live in /styles/app.css. */
export function ensureShellStyles(_doc: Document = document): void {}

let dialogCount = 0

/**
 * Opens a modal dialog titled `title`, with `body` inside it, and returns it. The
 * dialog is removed from the page when it closes, by its button, Escape, or code.
 */
export function openShellDialog(title: string, body: Node[], doc: Document = document): HTMLDialogElement {
  ensureShellStyles(doc)
  if (doc.defaultView) publishVisibleViewport(doc.defaultView, doc)
  dialogCount += 1
  const titleId = `cs-dialog-title-${dialogCount}`
  const dialog = doc.createElement('dialog')
  dialog.className = 'cs-dialog'
  dialog.setAttribute('aria-labelledby', titleId)

  const head = doc.createElement('div')
  head.className = 'cs-dialog-head'
  const heading = doc.createElement('h2')
  heading.id = titleId
  heading.textContent = title
  const close = doc.createElement('button')
  close.type = 'button'
  close.className = 'cs-icon-btn'
  close.setAttribute('aria-label', 'Close')
  close.textContent = '✕'
  close.addEventListener('click', () => dialog.close())
  head.append(heading, close)

  const content = doc.createElement('div')
  content.className = 'cs-dialog-body'
  content.append(...body)

  dialog.append(head, content)
  dialog.addEventListener('close', () => dialog.remove())
  doc.body.append(dialog)
  showDialog(dialog, doc, { shade: 'cs-shade', dialog: 'cs-in-page' })
  return dialog
}
