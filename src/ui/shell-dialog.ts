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
  // Every WebView the shells ship has showModal(); the fallback only keeps an old one usable.
  if (overArSession(doc)) showInPage(dialog, doc)
  else if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.setAttribute('open', '')
  return dialog
}

/**
 * A WebXR AR session with a DOM overlay shows the page's body over the camera, and on an Android tablet's Chrome nothing
 * in the top layer above it: a modal dialog was open, made the rest of the page inert and was never seen. The body is
 * the document's full-screen element for as long as the session is (src/ar/webxr.ts asks for it as the overlay).
 */
const overArSession = (doc: Document): boolean => !!doc.body && doc.fullscreenElement === doc.body

/** The dialog as part of the page, over a shade that takes the taps meant for what is behind it. */
function showInPage(dialog: HTMLDialogElement, doc: Document): void {
  const shade = doc.createElement('div')
  shade.className = 'cs-shade'
  dialog.classList.add('cs-in-page')
  // A tap on either is not also a tap on the room.
  for (const element of [shade, dialog]) element.addEventListener('beforexrselect', (event) => event.preventDefault())
  dialog.addEventListener('close', () => shade.remove())
  dialog.before(shade)
  dialog.setAttribute('open', '')
}
