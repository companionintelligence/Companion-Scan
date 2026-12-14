/**
 * Copy text for the person, at whatever address the page was opened.
 *
 * navigator.clipboard exists only in a secure context: HTTPS, or localhost. A Scan server opened over plain http (a LAN
 * address, a Companion Hub's direct port) has none, so the call threw and a copy button did nothing (EA-07). Then the
 * text goes into a selected field under the button and the browser is asked to copy it (document.execCommand, which needs
 * no secure context). Where that is refused too, the field stays, its text selected, for the person to copy with the
 * keyboard or the touch menu.
 *
 * Styles: `.copy-fallback` in public/styles/app.css.
 */
import { icon } from './icons.ts'

/** `selected`: nothing was written to the clipboard, and the field on screen holds the text, selected. */
export type CopyOutcome = 'copied' | 'selected'

export interface CopyOptions {
  /** The field for a hand copy goes right after this element, such as the button that was pressed. */
  after: HTMLElement
  /** The text holds a key or a token: the field is drawn blurred, as the page draws a key. */
  secret?: boolean
}

/** What says an automatic copy was refused, and how to make it by hand. */
export const COPY_BY_HAND = 'Could not copy automatically. The text is selected: press Ctrl+C (⌘C on a Mac), or touch and hold it and choose Copy.'

/** The field on screen, one at a time. */
let openFallback: HTMLElement | null = null

/** Takes the hand-copy field off the page: when its menu closes, or what it holds is no longer this page's. */
export function clearCopyFallback(): void {
  openFallback?.remove()
  openFallback = null
}

export async function copyText(text: string, { after, secret = false }: CopyOptions): Promise<CopyOutcome> {
  clearCopyFallback()
  const doc = after.ownerDocument
  const clipboard = doc.defaultView?.navigator.clipboard
  if (clipboard) {
    try {
      await clipboard.writeText(text)
      return 'copied'
    } catch { /* refused (no permission, the page not focused): try the field */ }
  }
  // Cleared again: a second press while the first was waiting must not leave two fields.
  clearCopyFallback()
  const focused = doc.activeElement as HTMLElement | null
  const { box, field } = fallbackField(doc, text, secret, after)
  after.after(box)
  openFallback = box
  field.focus({ preventScroll: true })
  field.select()
  field.setSelectionRange(0, text.length)
  if (copyCommand(doc, text)) {
    clearCopyFallback()
    focused?.focus?.({ preventScroll: true })
    return 'copied'
  }
  box.scrollIntoView?.({ block: 'nearest' })
  return 'selected'
}

/** The note, the read-only text and a close button. */
function fallbackField(doc: Document, text: string, secret: boolean, after: HTMLElement): { box: HTMLDivElement; field: HTMLTextAreaElement } {
  const box = doc.createElement('div')
  box.className = secret ? 'copy-fallback is-secret' : 'copy-fallback'
  const note = doc.createElement('p')
  note.className = 'copy-fallback-note'
  note.setAttribute('role', 'status')
  note.textContent = COPY_BY_HAND
  const field = doc.createElement('textarea')
  field.className = 'copy-fallback-text'
  field.readOnly = true
  field.spellcheck = false
  field.rows = Math.min(8, Math.max(2, text.split('\n').length))
  field.value = text
  field.setAttribute('aria-label', 'Text to copy')
  const close = doc.createElement('button')
  close.type = 'button'
  close.className = 'copy-fallback-close'
  close.setAttribute('aria-label', 'Close the text to copy')
  close.innerHTML = icon('close')
  close.addEventListener('click', () => {
    clearCopyFallback()
    after.focus?.({ preventScroll: true })
  })
  box.append(note, field, close)
  return { box, field }
}

/**
 * Asks the browser to copy, and writes `text` into the copy its command makes. True only when that happened: a command
 * that answers yes without making a copy event has put nothing on the clipboard.
 */
function copyCommand(doc: Document, text: string): boolean {
  let wrote = false
  const write = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    wrote = true
  }
  doc.addEventListener('copy', write, true)
  try {
    return doc.execCommand('copy') && wrote
  } catch {
    return false
  } finally {
    doc.removeEventListener('copy', write, true)
  }
}
