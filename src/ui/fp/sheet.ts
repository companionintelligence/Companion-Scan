/**
 * The bottom sheet (the design's section 5). A 40 x 4 grab handle in a 48 px drag area, the title (20/26 600) on the
 * left, a Close word on the right only when there are no pinned actions, content that scrolls, and pinned actions
 * over a hairline. Top corners 20 px; up to 60% of the visible height for its content, or 92% when full; it rides
 * above the on-screen keyboard. Focus goes to the title on open and back to whatever opened it on close.
 *
 * It closes by dragging down (./../sheet-drag.ts), Back, Escape, Close or a tap on the scrim, and every one of those
 * goes through the back stack (./back-stack.ts), so Back always closes the top sheet first. A sheet over the camera
 * is a layer like any other: nothing here stops the walk.
 */
import { publishVisibleViewport } from '../keyboard.ts'
import { dragSheetToClose } from '../sheet-drag.ts'
import { showDialog } from '../top-layer.ts'
import { backStack, type BackStack, type LayerHandle } from './back-stack.ts'
import { h, uid, type Child } from './dom.ts'

/** The sheet's falling animation is 240 ms (--scan-dur-sheet); this is when it is removed if no animation ends. */
export const SHEET_LEAVE_MS = 300

export interface SheetOptions {
  title: string
  body: readonly Child[]
  /** Pinned at the foot, primary first. */
  actions?: readonly HTMLElement[]
  /** 92% of the visible height, for long content and forms. */
  full?: boolean
  /** Called once the sheet is closed, by any route. */
  onClose?: () => void
  /** Called once the closed sheet has left the page, after its falling animation. */
  onRemoved?: () => void
  /** Close on the right even with pinned actions, as More during a walk (A14) draws it. */
  closeWord?: boolean
  /** Back, Escape and the scrim ask this first; resolve true to let the sheet close. */
  ask?: () => boolean | Promise<boolean>
  /** The element that gets focus on open, in place of the title. */
  initialFocus?: HTMLElement
  /** Extra classes on the sheet, as `fp-confirm`. */
  className?: string
  /** `alertdialog` for the confirm sheet. */
  role?: 'dialog' | 'alertdialog'
  /** An element whose text describes the sheet (`aria-describedby`). */
  describedBy?: HTMLElement
}

export interface SheetHandle {
  readonly element: HTMLDialogElement
  readonly open: boolean
  /** Closes the sheet from code, as Close does. */
  close(): void
}

export function openSheet(doc: Document, options: SheetOptions, stack: BackStack = backStack()): SheetHandle {
  if (doc.defaultView) publishVisibleViewport(doc.defaultView, doc)
  const titleId = uid('fp-sheet-title')
  const title = h(doc, 'h2', 'fp-sheet-title', { id: titleId, tabindex: '-1' }, [options.title])
  const hasActions = (options.actions?.length ?? 0) > 0
  const closeButton = hasActions && !options.closeWord
    ? null
    : h(doc, 'button', 'fp-btn is-text fp-sheet-close', { type: 'button' }, [h(doc, 'span', 'fp-btn-label', {}, ['Close'])])
  const top = h(doc, 'div', 'fp-sheet-top', {}, [
    h(doc, 'div', 'fp-sheet-grab', { 'aria-hidden': 'true' }),
    h(doc, 'div', 'fp-sheet-head', {}, [title, closeButton]),
  ])
  const classes = ['fp-sheet']
  if (options.full) classes.push('is-full')
  if (options.className) classes.push(options.className)
  const dialog = h(doc, 'dialog', classes.join(' '), { 'aria-labelledby': titleId }, [
    top,
    h(doc, 'div', 'fp-sheet-body', {}, options.body),
    hasActions ? h(doc, 'div', 'fp-sheet-actions', {}, [...options.actions!]) : null,
  ])
  if (options.role === 'alertdialog') dialog.setAttribute('role', 'alertdialog')
  if (options.describedBy) {
    options.describedBy.id ||= uid('fp-sheet-body')
    dialog.setAttribute('aria-describedby', options.describedBy.id)
  }

  // Checked by shape, not `instanceof HTMLElement`, so the builder runs where the page's constructors aren't globals.
  const active = doc.activeElement as HTMLElement | null
  const opener = active && active !== doc.body && typeof active.focus === 'function' ? active : null
  let closed = false
  const remove = (): void => {
    if (dialog.open) dialog.close()
    dialog.remove()
    options.onRemoved?.()
    if (opener && opener.isConnected) opener.focus()
  }
  const finish = (): void => {
    if (closed) return
    closed = true
    options.onClose?.()
    // The sheet falls (or fades, under reduced motion) before it leaves; the animation's end, or a timer a little
    // longer than it, takes it off the page. Without a window there is nothing to watch.
    const win = doc.defaultView
    if (!win) {
      remove()
      return
    }
    dialog.classList.add('is-closing')
    let removed = false
    const once = (): void => {
      if (removed) return
      removed = true
      remove()
    }
    dialog.addEventListener('animationend', (event) => {
      if (event.target === dialog) once()
    })
    win.setTimeout(once, SHEET_LEAVE_MS)
  }

  ;(stack.root ?? doc.body).append(dialog)
  // Over a browser's AR session the sheet is part of the page: its shade is the scrim, whose tap is Back.
  const show = (): void => showDialog(dialog, doc, { shade: 'fp-shade', dialog: 'is-in-page', onShade: () => stack.back() })
  show()
  const layer: LayerHandle = stack.push({ close: finish, ...(options.ask ? { ask: options.ask } : {}) })

  closeButton?.addEventListener('click', () => layer.dismiss())
  // Escape is Back.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    stack.back()
  })
  // The browser can close the dialog itself, with no cancel first: Escape, or Chrome's Back on Android, when there has
  // been no tap since the last close. That is a Back too. A sheet that asks is put back up to ask.
  dialog.addEventListener('close', () => {
    if (closed) return
    if (options.ask) show()
    stack.back()
  })
  // A tap on the scrim lands on the dialog element, outside its box.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    const outside = event.clientY < box.top || event.clientY > box.bottom || event.clientX < box.left || event.clientX > box.right
    if (outside) stack.back()
  })
  dragSheetToClose(top, dialog, () => stack.back())

  ;(options.initialFocus ?? title).focus()

  return {
    element: dialog,
    get open() {
      return !closed
    },
    close() {
      layer.dismiss()
    },
  }
}

/** Busy: the sheet says it is working (`aria-busy`) while its primary shows a spinner and an -ing word. */
export function setSheetBusy(sheet: SheetHandle, busy: boolean): void {
  if (busy) sheet.element.setAttribute('aria-busy', 'true')
  else sheet.element.removeAttribute('aria-busy')
}

/** A 15/21 Muted line inside a sheet. */
export function fpSheetNote(doc: Document, text: string): HTMLElement {
  return h(doc, 'p', 'fp-sheet-note', {}, [text])
}
