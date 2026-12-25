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

import type { BackStack } from './fp/back-stack.ts'
import { publishVisibleViewport } from './keyboard.ts'
import { showDialog } from './top-layer.ts'

/** Kept so shells that still call it compile; the styles now live in /styles/app.css. */
export function ensureShellStyles(_doc: Document = document): void {}

let dialogCount = 0

/**
 * Opens a modal dialog titled `title`, with `body` inside it, and returns it. The
 * dialog is removed from the page when it closes, by its button, Escape, or code.
 *
 * Given the page's back stack (src/ui/fp/back-stack.ts), the dialog is a layer on
 * it, as a sheet is: Back closes it before anything under it, so Back on Help
 * during a walk closes Help and does not ask to leave the scan.
 */
export function openShellDialog(title: string, body: Node[], doc: Document = document, stack?: BackStack): HTMLDialogElement {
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
  if (stack) {
    const layer = stack.push({ close: () => dialog.close() })
    // Its own Close, Escape or code: the entry comes off the history too, so the next Back is not spent on nothing.
    dialog.addEventListener('close', () => layer.dismiss())
  }
  return dialog
}
