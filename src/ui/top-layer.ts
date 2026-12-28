/**
 * Where a dialog or a toast opens: the browser's top layer or, over a WebXR AR session, the page itself.
 *
 * A WebXR AR session with a DOM overlay shows the page's body over the camera and on an Android tablet's Chrome nothing
 * in the top layer above it: a modal dialog was open, made the rest of the page inert and was never seen. The body is
 * the document's full-screen element for as long as the session is (src/ar/webxr.ts asks for it as the overlay).
 */
export const overArSession = (doc: Document): boolean => !!doc.body && doc.fullscreenElement === doc.body

/** The last dialog still open, including dialogs drawn over an AR session. */
export function topDialog(doc: Document): HTMLDialogElement | null {
  const open = doc.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.is-closing)')
  return open.length > 0 ? open[open.length - 1]! : null
}

/** The classes a dialog drawn in the page gets, with its shade's and what a tap on the shade does. */
export interface InPage {
  shade: string
  dialog: string
  onShade?: () => void
}

/**
 * Opens a dialog that is already on the page: modal, or over an AR session as part of the page over a shade that takes
 * the taps meant for what is behind it. The shade goes when the dialog closes.
 */
export function showDialog(dialog: HTMLDialogElement, doc: Document, inPage: InPage): void {
  if (!overArSession(doc)) {
    // Every WebView the shells ship has showModal(); the fallback only keeps an old one usable.
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return
  }
  const shade = doc.createElement('div')
  shade.className = inPage.shade
  dialog.classList.add(inPage.dialog)
  // A tap on either is not also a tap on the room.
  for (const element of [shade, dialog]) element.addEventListener('beforexrselect', (event) => event.preventDefault())
  if (inPage.onShade) shade.addEventListener('click', inPage.onShade)
  dialog.addEventListener('close', () => shade.remove(), { once: true })
  dialog.before(shade)
  dialog.setAttribute('open', '')
}
