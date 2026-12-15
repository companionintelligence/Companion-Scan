/**
 * The popover menu (the design's section 5, "More on a page"): a raised card under the button that opened it, each
 * item a 48 px row with an icon and its words, a hairline between groups and a red icon on the destructive one, with
 * the words in Text. Home's More opens it (A07: Place settings, Delete place).
 *
 * It is a modal `dialog` with a clear backdrop, so focus stays in it and a tap anywhere else closes it. It is a layer on
 * the back stack (./back-stack.ts): Back, Escape and that tap close it. Focus goes back to the button. The arrow
 * keys, Home and End move between the items. Choosing one closes the menu first, then runs it, so what it opens sits
 * above Home and not above the menu.
 */
import type { LucideName } from '../icons.ts'
import { showDialog } from '../top-layer.ts'
import { backStack, type BackStack, type LayerHandle } from './back-stack.ts'
import { h, iconEl } from './dom.ts'

export interface MenuItem {
  label: string
  icon: LucideName
  /** The destructive item: a red icon, Text words. */
  danger?: boolean
  /** A hairline above it. */
  separated?: boolean
  run(): void
}

export interface MenuHandle {
  readonly element: HTMLDialogElement
  readonly open: boolean
  close(): void
}

/** The gap between the button and the menu under it. */
const GAP_PX = 4

export function openMenu(doc: Document, anchor: HTMLElement, items: readonly MenuItem[], stack: BackStack = backStack()): MenuHandle {
  const buttons: HTMLButtonElement[] = []
  const list = h(doc, 'div', 'fp-menu', { role: 'menu' })
  const label = anchor.getAttribute('aria-label') ?? anchor.textContent?.trim() ?? ''
  if (label) list.setAttribute('aria-label', label)
  for (const item of items) {
    if (item.separated && buttons.length > 0) list.append(h(doc, 'div', 'fp-menu-sep', { role: 'separator' }))
    const button = h(doc, 'button', item.danger ? 'fp-menu-item is-danger' : 'fp-menu-item', { type: 'button', role: 'menuitem', tabindex: '-1' }, [
      iconEl(doc, item.icon),
      h(doc, 'span', 'fp-menu-label', {}, [item.label]),
    ])
    button.addEventListener('click', () => choose(item))
    buttons.push(button)
    list.append(button)
  }
  const dialog = h(doc, 'dialog', 'fp-menu-layer', {}, [list])

  // Under the button, its right edge on the button's right edge, as the kit draws it.
  const box = anchor.getBoundingClientRect()
  const width = doc.documentElement.clientWidth || doc.defaultView?.innerWidth || 0
  list.style.top = `${Math.round(box.bottom + GAP_PX)}px`
  list.style.right = `${Math.max(0, Math.round(width - box.right))}px`

  let closed = false
  const finish = (): void => {
    if (closed) return
    closed = true
    anchor.setAttribute('aria-expanded', 'false')
    if (dialog.open) dialog.close()
    dialog.remove()
    if (anchor.isConnected) anchor.focus()
  }

  doc.body.append(dialog)
  showDialog(dialog, doc, { shade: 'fp-shade', dialog: 'is-in-page' })
  // With no room under the button, as on the last row of a sheet, the card opens over it.
  const height = list.offsetHeight
  const screen = doc.documentElement.clientHeight || doc.defaultView?.innerHeight || 0
  if (height > 0 && screen > 0 && box.bottom + GAP_PX + height > screen) list.style.top = `${Math.max(GAP_PX, Math.round(box.top - GAP_PX - height))}px`
  anchor.setAttribute('aria-expanded', 'true')
  const layer: LayerHandle = stack.push({ close: finish })

  function choose(item: MenuItem): void {
    if (closed) return
    layer.dismiss()
    item.run()
  }

  // Escape is Back.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    stack.back()
  })
  // The browser can close the dialog itself with no cancel first (Chrome's Back on Android): that is a Back too.
  dialog.addEventListener('close', () => {
    if (!closed) stack.back()
  })
  // A tap outside the card lands on the dialog itself, which fills the screen.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) stack.back()
  })
  list.addEventListener('keydown', (event) => {
    const at = buttons.indexOf(doc.activeElement as HTMLButtonElement)
    const to = event.key === 'ArrowDown' ? (at + 1) % buttons.length
      : event.key === 'ArrowUp' ? (at - 1 + buttons.length) % buttons.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? buttons.length - 1
            : null
    if (to === null) return
    event.preventDefault()
    buttons[to]?.focus()
  })

  buttons[0]?.focus()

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
