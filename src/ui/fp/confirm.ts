/**
 * The confirm sheet (the design's section 5): the one style for every destructive action. The title is a question
 * that names the thing (Delete Living room?), the body says what goes and what stays, and the two buttons are a
 * danger fill that names the action (Delete room) and Keep it. Focus starts on Keep it, so a stray Enter keeps.
 * Back, Escape, the scrim and dragging it down all keep.
 */
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton } from './button.ts'
import { h } from './dom.ts'
import { openSheet } from './sheet.ts'

export interface ConfirmOptions {
  /** A question that names the thing: Delete Living room? */
  title: string
  /** What goes and what stays. */
  body: string
  /** The action, named: Delete room. */
  action: string
  /** The way out. Keep it, unless the design names another. */
  keep?: string
  /** One more thing that stays, said after the body. */
  also?: string
}

/** Resolves true when the action is chosen, false for every way of keeping. */
export function confirmSheet(doc: Document, options: ConfirmOptions, stack: BackStack = backStack()): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let chosen = false
    const body = h(doc, 'p', 'fp-confirm-body', {}, [options.also ? `${options.body} ${options.also}` : options.body])
    const danger = fpButton(doc, { label: options.action, kind: 'danger', block: true })
    const keep = fpButton(doc, { label: options.keep ?? 'Keep it', kind: 'secondary', block: true })
    const sheet = openSheet(doc, {
      title: options.title,
      body: [body],
      actions: [danger, keep],
      className: 'fp-confirm',
      role: 'alertdialog',
      describedBy: body,
      initialFocus: keep,
      onClose: () => resolve(chosen),
    }, stack)
    danger.addEventListener('click', () => {
      chosen = true
      sheet.close()
    })
    keep.addEventListener('click', () => sheet.close())
  })
}
