/**
 * A page (the design's section 5): the screen's own ground over the whole scanner, with a top bar when it has a Back
 * (< Back names the way out), a body that scrolls and, when it has one, a pinned block at the foot.
 *
 * A root page (the first run's Welcome and connect and Your first room) has no Back and no layer on the back stack: it
 * is the screen. A page with a Back is a layer (./back-stack.ts), so the phone's Back closes it as the bar's Back does.
 * Whatever is behind a page is inert while it is open, so neither a tap nor a screen reader reaches it; the sheets and
 * the toast's live region are left alone. Focus goes to the page's heading on open and back to what opened it on close.
 * A page opened on a stack with a root (`innerBackStack`) goes in that root, as its sheets do: the editor's Share puts
 * them in a `.page-scan` part of a page that is not the scanner's, so the pages there are drawn as the scanner draws them.
 */
import { backStack, type BackStack, type CloseReason, type LayerHandle } from './back-stack.ts'
import { h, uid, type Child } from './dom.ts'
import { fpTopBar, setTopBarScrolled, type BarAction } from './topbar.ts'

export interface PageOptions {
  /** The page's heading. It labels the page and takes focus on open. */
  heading: HTMLElement
  body: readonly Child[]
  /** The pinned block's buttons, primary first. */
  pinned?: readonly HTMLElement[]
  /** A Back in a top bar, which makes the page a layer. Its word names the parent: Back, Home. */
  back?: { label: string }
  /** The page's own top bar in place of that one, given what closes the page. Such a page is a layer too. */
  bar?: (dismiss: () => void) => HTMLElement
  /** The top bar's buttons after Back, as the Room page's More. */
  actions?: readonly BarAction[]
  /** `stage` for a layer that stays Night in both themes, as the film stage (A28) and the camera are. */
  surface?: 'page' | 'stage'
  /** Back asks this first, the bar's and the phone's alike: resolve true to let the page close. */
  ask?: () => boolean | Promise<boolean>
  /** Extra classes on the page. */
  className?: string
  /** Called once the page is closed, by any route, with why: `back` for a Back, the bar's, the browser's or the phone's. */
  onClose?: (reason: CloseReason) => void
}

export interface PageHandle {
  readonly element: HTMLElement
  /** The part that scrolls. */
  readonly body: HTMLElement
  readonly open: boolean
  /** Closes the page from code. A layer closes through the back stack, as Back does. */
  close(): void
}

/**
 * Sets `inert` on everything beside `page` and beside each element it is in, up to the body, except what must stay live.
 * Returns what undoes it.
 */
function inertBehind(doc: Document, page: HTMLElement): () => void {
  const marked: Element[] = []
  for (let at = page; at !== doc.body && at.parentElement; at = at.parentElement) {
    for (const child of [...at.parentElement.children]) {
      if (child === at || child.hasAttribute('inert')) continue
      if (child.matches('.fp-sheet, .fp-toast-host, script, style, template')) continue
      child.setAttribute('inert', '')
      marked.push(child)
    }
  }
  return () => {
    for (const element of marked) element.removeAttribute('inert')
  }
}

export function openPage(doc: Document, options: PageOptions, stack: BackStack = backStack()): PageHandle {
  options.heading.id ||= uid('fp-page-title')
  options.heading.setAttribute('tabindex', '-1')
  const body = h(doc, 'div', 'fp-page-body', {}, options.body)
  const classes = [options.surface === 'stage' ? 'fp-stage' : 'fp-page']
  if (options.className) classes.push(options.className)
  const page = h(doc, 'div', classes.join(' '), { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': options.heading.id })
  let layer: LayerHandle | null = null
  const ask = options.ask
  if (options.back) {
    // A page that asks goes through Back, which asks. The rest close at once.
    const onBack = (): void => {
      if (ask) stack.back()
      else layer?.dismiss('back')
    }
    const bar = fpTopBar(doc, { kind: 'page', back: { label: options.back.label, onBack }, ...(options.actions ? { actions: options.actions } : {}) })
    body.addEventListener('scroll', () => setTopBarScrolled(bar, body.scrollTop > 0), { passive: true })
    page.append(bar)
  } else if (options.bar) {
    const bar = options.bar(() => layer?.dismiss('back'))
    body.addEventListener('scroll', () => setTopBarScrolled(bar, body.scrollTop > 0), { passive: true })
    page.append(bar)
  }
  page.append(body)
  if (options.pinned?.length) page.append(h(doc, 'div', 'fp-pinned', {}, options.pinned))

  const active = doc.activeElement as HTMLElement | null
  const opener = active && active !== doc.body && typeof active.focus === 'function' ? active : null
  ;(stack.root ?? doc.body).append(page)
  const restore = inertBehind(doc, page)
  let closed = false
  const finish = (reason: CloseReason): void => {
    if (closed) return
    closed = true
    restore()
    page.remove()
    options.onClose?.(reason)
    if (opener && opener.isConnected) opener.focus()
  }
  if (options.back || options.bar) layer = stack.push({ close: finish, ...(ask ? { ask } : {}) })
  options.heading.focus()

  return {
    element: page,
    body,
    get open() {
      return !closed
    },
    close() {
      if (layer) layer.dismiss()
      else finish('closed')
    },
  }
}
