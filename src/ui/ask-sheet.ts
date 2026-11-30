/**
 * A yes-or-no question (with, at most, a second way to say yes) as a bottom sheet with large buttons, in place of the
 * browser's small confirm box.
 *
 * It is the shell dialog (./shell-dialog.ts), placed at the bottom of the screen (index.html .cs-sheet). The close
 * button, Escape and a tap outside it all mean no.
 */
import { openShellDialog } from './shell-dialog.ts'

export interface AskSheetOptions {
  title: string
  /** Shown above the buttons, one paragraph each. */
  lines: readonly string[]
  confirm: string
  cancel: string
  /** A second way to say yes, between the two. */
  alternative?: string
  /** The confirm button loses something that cannot be got back. */
  danger?: boolean
}

export type SheetAnswer = boolean | 'alternative'

export function askSheet(options: AskSheetOptions, doc: Document = document): Promise<SheetAnswer> {
  return new Promise<SheetAnswer>((resolve) => {
    let answered = false
    const answer = (value: SheetAnswer): void => {
      if (answered) return
      answered = true
      resolve(value)
    }
    const paragraphs = options.lines.map((text) => {
      const p = doc.createElement('p')
      p.textContent = text
      return p
    })
    const button = (id: string, className: string, text: string, value: SheetAnswer): HTMLButtonElement => {
      const el = doc.createElement('button')
      el.type = 'button'
      el.id = id
      el.className = className
      el.textContent = text
      el.addEventListener('click', () => {
        answer(value)
        dialog.close()
      })
      return el
    }
    const actions = doc.createElement('div')
    actions.className = 'cs-actions cs-actions-stacked'
    actions.append(
      button('sheet-confirm', options.danger ? 'cs-btn cs-btn-danger' : 'cs-btn cs-btn-primary', options.confirm, true),
      ...(options.alternative ? [button('sheet-alternative', 'cs-btn', options.alternative, 'alternative')] : []),
      button('sheet-cancel', 'cs-btn cs-btn-quiet', options.cancel, false),
    )
    const dialog = openShellDialog(options.title, [...paragraphs, actions], doc)
    dialog.classList.add('cs-sheet')
    // A tap on the dimmed page lands on the dialog element itself.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close()
    })
    dialog.addEventListener('close', () => answer(false))
  })
}
