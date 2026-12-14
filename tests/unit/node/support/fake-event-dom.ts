/**
 * A stand-in DOM with real event propagation, for tests that depend on which listener hears a press first
 * (tests/unit/node/move_mode.test.ts) or on a click not travelling up (tests/unit/node/scan_health_panel.test.ts).
 *
 * An event goes down from the window to its target (capture listeners, the target's own included) and back up
 * (the others), the order the DOM standard gives; one that does not bubble (`toggle`) is not heard on the way up. A listener added twice with the same phase is kept once, which
 * TransformControls relies on: it adds its pointermove listener again on every press. A listener that throws does
 * not stop the others, as in a browser; what it threw is kept in the window's `errors` for the test to check.
 *
 * It cannot say how anything looks or lays out. The canvas has a fixed size so three's controls can turn a press
 * into a ray.
 *
 * Not a test file: it has no `.test.ts` name, so no runner collects it.
 */

export class FakeEvent {
  [key: string]: unknown
  readonly type: string
  target: FakeTarget | null = null
  currentTarget: FakeTarget | null = null
  bubbles = true
  defaultPrevented = false
  propagationStopped = false

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type
    Object.assign(this, init)
  }

  preventDefault(): void {
    this.defaultPrevented = true
  }

  stopPropagation(): void {
    this.propagationStopped = true
  }
}

type Listener = (event: FakeEvent) => void
type ListenerOptions = boolean | { capture?: boolean; passive?: boolean } | undefined

const captures = (options: ListenerOptions): boolean => (typeof options === 'boolean' ? options : !!options?.capture)

export class FakeTarget {
  parentNode: FakeTarget | null = null
  /** What listeners threw, kept on the root of the tree an event travelled. */
  readonly errors: unknown[] = []
  private registrations: Array<{ type: string; fn: Listener; capture: boolean }> = []

  addEventListener(type: string, fn: Listener, options?: ListenerOptions): void {
    const capture = captures(options)
    if (this.registrations.some((r) => r.type === type && r.fn === fn && r.capture === capture)) return
    this.registrations.push({ type, fn, capture })
  }

  removeEventListener(type: string, fn: Listener, options?: ListenerOptions): void {
    const capture = captures(options)
    this.registrations = this.registrations.filter((r) => !(r.type === type && r.fn === fn && r.capture === capture))
  }

  dispatchEvent(event: FakeEvent): FakeEvent {
    const path: FakeTarget[] = []
    for (let node: FakeTarget | null = this; node; node = node.parentNode) path.push(node)
    event.target = this
    const errors = path[path.length - 1]!.errors
    for (let i = path.length - 1; i >= 0 && !event.propagationStopped; i--) path[i]!.invoke(event, true, errors)
    const rising = event.bubbles ? path.length : 1
    for (let i = 0; i < rising && !event.propagationStopped; i++) path[i]!.invoke(event, false, errors)
    return event
  }

  private invoke(event: FakeEvent, capture: boolean, errors: unknown[]): void {
    for (const registration of [...this.registrations]) {
      if (registration.type !== event.type || registration.capture !== capture) continue
      // One removed by an earlier listener for this same event does not run.
      if (!this.registrations.includes(registration)) continue
      event.currentTarget = this
      try {
        registration.fn(event)
      } catch (error) {
        errors.push(error)
      }
    }
  }
}

export class FakeElement extends FakeTarget {
  readonly tagName: string
  readonly ownerDocument: FakeDocument
  children: FakeElement[] = []
  id = ''
  className = ''
  type = ''
  title = ''
  hidden = false
  disabled = false
  open = false
  clientWidth = 800
  clientHeight = 600
  readonly style: Record<string, string> = {}
  readonly dataset: Record<string, string> = {}
  private readonly attributes = new Map<string, string>()
  private ownText = ''
  private markup = ''

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super()
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
  }

  get textContent(): string {
    return this.children.length ? this.children.map((child) => child.textContent).join('') : this.ownText
  }

  set textContent(value: string) {
    this.detachChildren()
    this.ownText = value
  }

  get innerHTML(): string {
    return this.markup
  }

  /** Markup is recorded and never parsed, so a test can tell whether data reached it. */
  set innerHTML(value: string) {
    this.detachChildren()
    this.ownText = ''
    this.markup = value
    this.ownerDocument.markupWritten.push(value)
  }

  readonly classList = {
    add: (name: string): void => {
      if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim()
    },
    contains: (name: string): boolean => this.className.split(/\s+/).includes(name),
    remove: (name: string): void => {
      this.className = this.className.split(/\s+/).filter((part) => part && part !== name).join(' ')
    },
    toggle: (name: string, force?: boolean): boolean => {
      const on = force ?? !this.classList.contains(name)
      if (on) this.classList.add(name)
      else this.classList.remove(name)
      return on
    },
  }

  get isConnected(): boolean {
    for (let node: FakeTarget | null = this; node; node = node.parentNode) if (node instanceof FakeDocument) return true
    return false
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null
  }

  /** `.class` and `[data-name]` only: any other selector throws, so a new one cannot quietly match nothing. */
  querySelectorAll(selector: string): FakeElement[] {
    const name = /^\.([\w-]+)$/.exec(selector)?.[1]
    const data = /^\[data-([a-z]+)\]$/.exec(selector)?.[1]
    if (!name && !data) throw new Error(`the stand-in DOM cannot match ${selector}`)
    const match = (element: FakeElement): boolean => (name ? element.classList.contains(name) : element.dataset[data!] !== undefined)
    return this.children.flatMap((child) => child.findAll(match))
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  insertBefore(node: FakeElement, before: FakeElement | null): FakeElement {
    node.remove()
    node.parentNode = this
    const at = before ? this.children.indexOf(before) : -1
    this.children.splice(at < 0 ? this.children.length : at, 0, node)
    return node
  }

  after(node: FakeElement): void {
    const parent = this.parentElement
    parent?.insertBefore(node, parent.children[parent.children.indexOf(this) + 1] ?? null)
  }

  // What a field for a copy by hand is asked to do (src/ui/copy-text.ts).
  select(): void {}
  setSelectionRange(_start: number, _end: number): void {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    this.append(child)
    return child
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.remove()
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.detachChildren()
    this.ownText = ''
    this.append(...nodes)
  }

  remove(): void {
    const parent = this.parentNode
    if (parent instanceof FakeElement) parent.children = parent.children.filter((child) => child !== this)
    this.parentNode = null
  }

  contains(other: FakeElement | null): boolean {
    for (let node: FakeTarget | null = other; node; node = node.parentNode) if (node === this) return true
    return false
  }

  /** This element and everything under it that `match` accepts, in document order. */
  findAll(match: (element: FakeElement) => boolean): FakeElement[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((child) => child.findAll(match))]
  }

  byClass(name: string): FakeElement[] {
    return this.findAll((element) => element.classList.contains(name))
  }

  focus(): void {
    // As in a browser, a disabled element cannot take focus.
    if (!this.disabled) this.ownerDocument.activeElement = this
  }

  /** A click as a browser delivers one: listeners first, then the default action of a <summary>. */
  click(): void {
    if (this.disabled) return
    if (this.tagName === 'BUTTON') this.focus()
    const event = this.dispatchEvent(new FakeEvent('click'))
    const details = this.tagName === 'SUMMARY' && this.parentNode instanceof FakeElement ? this.parentNode : null
    if (!details || event.defaultPrevented) return
    details.open = !details.open
    details.dispatchEvent(new FakeEvent('toggle', { bubbles: false }))
  }

  // What three's controls ask of the canvas they listen on.
  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight }
  }

  getRootNode(): FakeDocument {
    return this.ownerDocument
  }

  setPointerCapture(_pointerId: number): void {}
  releasePointerCapture(_pointerId: number): void {}

  private detachChildren(): void {
    const active = this.ownerDocument.activeElement
    for (const child of this.children) {
      // A browser moves focus to <body> when the focused element leaves the page.
      if (active && child.contains(active)) this.ownerDocument.activeElement = this.ownerDocument.body
      child.parentNode = null
    }
    this.children = []
  }
}

export class FakeDocument extends FakeTarget {
  readonly body: FakeElement
  activeElement: FakeElement | null
  pointerLockElement: FakeElement | null = null
  /** Every string given to any element's innerHTML. */
  readonly markupWritten: string[] = []

  constructor() {
    super()
    this.body = new FakeElement('body', this)
    this.body.parentNode = this
    this.activeElement = this.body
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this)
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement('#text', this)
    node.textContent = text
    return node
  }

  getElementById(id: string): FakeElement | null {
    return this.body.findAll((element) => element.id === id)[0] ?? null
  }

  /** A browser that refuses the copy command, so the text is left on the page for a copy by hand. */
  execCommand(_command: string): boolean {
    return false
  }
}

export class FakeWindow extends FakeTarget {
  readonly document = new FakeDocument()
  private readonly coarse: boolean

  /** `coarse`: the page's primary pointer is a finger. */
  constructor(coarse = false) {
    super()
    this.coarse = coarse
    this.document.parentNode = this
  }

  matchMedia(query: string): { matches: boolean } {
    return { matches: this.coarse && query === '(pointer: coarse)' }
  }
}
