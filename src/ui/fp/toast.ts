/**
 * The toast (the design's section 5): bottom centre, 12 px above the pinned button or bar, a 20 px icon by type, the
 * words, and at most one action (Undo, Open). It stays 4 s, or 8 s with an action, and the clock stops while a finger
 * is on it or focus is inside it. One at a time: a new toast replaces the one showing. It is never used for a
 * problem that needs a decision; that is the confirm sheet or an error card.
 *
 * The words are announced through a polite live region (`role="status"`), so a screen reader hears each toast as it
 * appears: the one that stays on the page, or over a modal dialog one inside it (below).
 *
 * The pinned block it sits over is found when it shows: the pinned actions of the sheet on top, or else the page's
 * pinned block (`.fp-pinned`). A screen whose pinned block is something else (the camera's footprint panel) names it.
 *
 * A modal dialog makes the rest of the page inert, so a toast shown over one goes in a live region inside it: drawn
 * above the page, its Undo still takes the tap. When that dialog closes, the toast moves to the one under it, or back
 * to the page's live region, for the time it has left.
 */
import type { LucideName } from '../icons.ts'
import { overArSession } from '../top-layer.ts'
import { h, iconEl } from './dom.ts'

export type ToastKind = 'ok' | 'info' | 'warn' | 'err' | 'plain'

export interface ToastOptions {
  message: string
  kind?: ToastKind
  /** In place of the type's icon. A plain toast's icon is in Text colour (Cabinet removed. Undo). */
  icon?: LucideName
  action?: { label: string, run: () => void }
  /** The pinned button or bar to sit 12 px above, in place of the one found on the page. */
  above?: Element
  /** Called once the toast has gone, by any route: `acted` when its action was pressed. */
  onDismiss?: (acted: boolean) => void
}

export interface ToastHandle {
  readonly element: HTMLElement
  dismiss(): void
}

export interface ToastClock {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
  now(): number
}

export const TOAST_MS = 4000
export const TOAST_WITH_ACTION_MS = 8000

const ICONS: Record<ToastKind, LucideName> = {
  ok: 'circle-check',
  info: 'info',
  warn: 'triangle-alert',
  err: 'circle-alert',
  plain: 'info',
}

const realClock: ToastClock = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

const showing = new WeakMap<Document, ToastHandle>()

/** Pinned actions of the sheet on top, or else the page's pinned block: the last one drawn. */
function pinnedBlock(doc: Document): Element | null {
  const sheets = doc.querySelectorAll('.fp-sheet[open]:not(.is-closing)')
  const top = sheets.length > 0 ? sheets[sheets.length - 1] : null
  if (top) return top.querySelector('.fp-sheet-actions')
  const pinned = [...doc.querySelectorAll('.fp-pinned')].filter((element) => element.getClientRects().length > 0)
  return pinned.length > 0 ? pinned[pinned.length - 1] : null
}

/**
 * Px from the bottom of the window to the top of `block`, where it rests, which the toast sits 12 px above. Null for
 * none, and the toast sits 12 px above the bottom inset.
 *
 * A sheet may still be sliding in (or up over the keyboard) when the toast shows, so a block on a sheet is measured
 * from the sheet's foot, which moves with it, and the foot's resting place is added: the sheet's own `bottom`.
 */
function pinnedHeight(doc: Document, block: Element | null): number | null {
  const view = doc.defaultView
  if (!block || !view) return null
  const top = block.getBoundingClientRect().top
  const sheet = block.closest('.fp-sheet')
  let height: number
  if (sheet) {
    const rest = typeof view.getComputedStyle === 'function' ? Number.parseFloat(view.getComputedStyle(sheet).bottom) || 0 : 0
    height = rest + sheet.getBoundingClientRect().bottom - top
  } else {
    height = view.innerHeight - top
  }
  return height > 0 ? Math.round(height) : null
}

/** The open dialog on top, which makes everything outside it inert. Null with none. */
function topDialog(doc: Document): HTMLDialogElement | null {
  const open = doc.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.is-closing)')
  return open.length > 0 ? open[open.length - 1]! : null
}

/** The live region a toast goes in: its own child of `within`, the open dialog on top or the page's body. */
function liveRegion(doc: Document, within: Element = doc.body): HTMLElement {
  const found = [...within.children].find((child) => child.classList.contains('fp-toast-host'))
  if (found) return found as HTMLElement
  const host = h(doc, 'div', 'fp-toast-host', { role: 'status', 'aria-live': 'polite' })
  within.append(host)
  return host
}

/** A dialog's live region goes once its toast has left it. The page's stays. */
function tidy(doc: Document, host: ParentNode | null): void {
  if (host && host !== doc.body && (host as Element).parentNode !== doc.body && host.children.length === 0) (host as Element).remove()
}

export function showToast(doc: Document, options: ToastOptions, clock: ToastClock = realClock): ToastHandle {
  showing.get(doc)?.dismiss()
  const kind = options.kind ?? 'plain'
  // A browser's AR session shows nothing in the top layer, so the toast is part of the page over it.
  const inPage = overArSession(doc)
  const toast = h(doc, 'div', `fp-toast is-${kind}${inPage ? ' is-in-page' : ''}`, inPage ? {} : { popover: 'manual' }, [
    iconEl(doc, options.icon ?? ICONS[kind]),
    h(doc, 'span', 'fp-toast-msg', {}, [options.message]),
  ])
  if (options.action) {
    const { label, run } = options.action
    const button = h(doc, 'button', 'fp-btn is-text', { type: 'button' }, [h(doc, 'span', 'fp-btn-label', {}, [label])])
    button.addEventListener('click', () => {
      acted = true
      handle.dismiss()
      run()
    })
    toast.append(button)
  }

  let acted = false
  let remaining = options.action ? TOAST_WITH_ACTION_MS : TOAST_MS
  let startedAt = 0
  let timer: unknown = null
  let held = 0
  let gone = false
  const start = (): void => {
    startedAt = clock.now()
    timer = clock.setTimeout(() => handle.dismiss(), remaining)
  }
  const hold = (): void => {
    held += 1
    if (held > 1 || timer === null) return
    clock.clearTimeout(timer)
    timer = null
    remaining = Math.max(0, remaining - (clock.now() - startedAt))
  }
  const release = (): void => {
    if (held === 0) return
    held -= 1
    if (held === 0 && !gone) start()
  }
  let touching = false
  toast.addEventListener('pointerdown', () => {
    if (touching) return
    touching = true
    hold()
  })
  for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
    toast.addEventListener(type, () => {
      if (!touching) return
      touching = false
      release()
    })
  }
  let focused = false
  toast.addEventListener('focusin', () => {
    focused = true
    hold()
  })
  toast.addEventListener('focusout', () => {
    focused = false
    release()
  })

  const handle: ToastHandle = {
    element: toast,
    dismiss() {
      if (gone) return
      gone = true
      if (timer !== null) clock.clearTimeout(timer)
      timer = null
      if (!inPage) toast.hidePopover?.()
      const host = toast.parentNode
      toast.remove()
      tidy(doc, host)
      if (showing.get(doc) === handle) showing.delete(doc)
      options.onDismiss?.(acted)
    },
  }
  let placed = false
  /** Into the live region of the dialog on top, or of the page; over a dialog it follows the dialog's close. */
  const place = (): void => {
    // On a move the block it was named to sit above may have gone with the screen it was on (the camera's panel):
    // measured hidden, the toast would sit above the top of the window.
    const above = placed && options.above && options.above.getClientRects().length === 0 ? undefined : options.above
    placed = true
    const pinned = pinnedHeight(doc, above ?? pinnedBlock(doc))
    if (pinned !== null) toast.style.setProperty('--fp-toast-over', `${pinned}px`)
    else toast.style.removeProperty('--fp-toast-over')
    // Over an AR session nothing is modal: the page's live region takes the tap.
    const dialog = inPage ? null : topDialog(doc)
    // A toast still on the page leaves the top layer before it moves. One that left with its dialog is hidden already.
    if (!inPage && toast.isConnected) toast.hidePopover?.()
    const from = toast.parentNode
    liveRegion(doc, dialog ?? doc.body).append(toast)
    if (from !== toast.parentNode) tidy(doc, from)
    // Focus that left with the dialog went with no focusout in some browsers (Firefox): the clock runs again.
    if (focused && !toast.contains(doc.activeElement)) {
      focused = false
      release()
    }
    // In the top layer, so a toast shows above a sheet that is already open.
    if (!inPage) toast.showPopover?.()
    dialog?.addEventListener('close', () => {
      if (!gone) place()
    }, { once: true })
  }
  place()
  showing.set(doc, handle)
  start()
  return handle
}
