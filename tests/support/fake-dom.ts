/**
 * A small fake DOM for the node unit tests of the redesign's components (src/ui/fp/): elements with attributes,
 * classes, styles and data, text, events that bubble, focus, `<dialog>` and popovers, `querySelector` over a few
 * selector forms, a window with a clock that only moves when told to, and a history whose traversals arrive (as
 * `popstate`) only when the test lets them, as a browser's arrive after the script that asked.
 *
 * It is not a browser: no layout (a test sets `rect` on an element to give it a box), no CSS, no default actions
 * beyond a click on a disabled button doing nothing. Builders take it as a `Document` through {@link asDocument}.
 *
 * Selectors: lists (`a, b`), descendant and child combinators, and compounds of a tag or `*`, `.class`, `#id`,
 * `[attr]`, `[attr="value"]`, `:not(...)`, `:last-child` and `:first-child`.
 */

export interface Rect { top: number, left: number, width: number, height: number }

type Listener = (event: FakeEvent) => void

export class FakeEvent {
  readonly type: string
  readonly bubbles: boolean
  target: FakeElement | null = null
  currentTarget: FakeElement | null = null
  defaultPrevented = false
  stopped = false
  stoppedNow = false

  /** `init`'s other fields (key, clientX, clientY) are copied onto the event. */
  constructor(type: string, init: { bubbles?: boolean } & Record<string, unknown> = {}) {
    const { bubbles, ...rest } = init
    this.type = type
    this.bubbles = bubbles ?? false
    Object.assign(this, rest)
  }

  preventDefault(): void {
    this.defaultPrevented = true
  }

  stopPropagation(): void {
    this.stopped = true
  }

  stopImmediatePropagation(): void {
    this.stopped = true
    this.stoppedNow = true
  }
}

abstract class FakeNode {
  parentNode: FakeElement | null = null
  readonly childNodes: FakeNode[] = []
  readonly ownerDocument: FakeDocument
  constructor(ownerDocument: FakeDocument) {
    this.ownerDocument = ownerDocument
  }

  abstract get textContent(): string

  get parentElement(): FakeElement | null {
    return this.parentNode
  }

  get isConnected(): boolean {
    let node: FakeNode | null = this
    while (node) {
      if (node === this.ownerDocument.documentElement) return true
      node = node.parentNode
    }
    return false
  }

  remove(): void {
    const parent = this.parentNode
    if (!parent) return
    parent.childNodes.splice(parent.childNodes.indexOf(this), 1)
    this.parentNode = null
    this.ownerDocument.refocusIfGone()
  }
}

export class FakeText extends FakeNode {
  data: string
  constructor(doc: FakeDocument, data: string) {
    super(doc)
    this.data = data
  }

  get textContent(): string {
    return this.data
  }
}

class FakeStyle {
  readonly props = new Map<string, string>()

  setProperty(name: string, value: string): void {
    this.props.set(name, value)
  }

  getPropertyValue(name: string): string {
    return this.props.get(name) ?? ''
  }

  removeProperty(name: string): string {
    const had = this.getPropertyValue(name)
    this.props.delete(name)
    return had
  }
}

class FakeClassList {
  private readonly element: FakeElement
  constructor(element: FakeElement) {
    this.element = element
  }

  private get names(): string[] {
    return (this.element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
  }

  private write(names: string[]): void {
    this.element.setAttribute('class', names.join(' '))
  }

  contains(name: string): boolean {
    return this.names.includes(name)
  }

  add(...names: string[]): void {
    const now = this.names
    for (const name of names) if (!now.includes(name)) now.push(name)
    this.write(now)
  }

  remove(...names: string[]): void {
    this.write(this.names.filter((name) => !names.includes(name)))
  }

  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.contains(name)
    if (on) this.add(name)
    else this.remove(name)
    return on
  }

  get length(): number {
    return this.names.length
  }
}

export class FakeElement extends FakeNode {
  readonly tagName: string
  readonly localName: string
  readonly attributes = new Map<string, string>()
  readonly style = new FakeStyle()
  readonly classList: FakeClassList
  readonly namespaceURI: string | null
  readonly dataset: Record<string, string | undefined>
  private readonly listeners = new Map<string, Listener[]>()
  value = ''
  placeholder = ''
  /** The box a test gives it; none means it isn't drawn. */
  rect: Rect | null = null
  /** The markup set through innerHTML (icons); nothing parses it. */
  private html = ''
  popoverShown = false

  constructor(doc: FakeDocument, tag: string, namespaceURI: string | null = null) {
    super(doc)
    this.classList = new FakeClassList(this)
    this.namespaceURI = namespaceURI
    this.localName = tag.toLowerCase()
    this.tagName = namespaceURI ? tag : tag.toUpperCase()
    this.dataset = new Proxy({}, {
      get: (_, key) => typeof key === 'string' ? this.getAttribute(dataName(key)) ?? undefined : undefined,
      set: (_, key, value) => {
        if (typeof key === 'string') this.setAttribute(dataName(key), String(value))
        return true
      },
    })
  }

  // ── attributes ────────────────────────────────────────────────────────────────────────────────────────────────────

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const on = force ?? !this.hasAttribute(name)
    if (on) this.setAttribute(name, '')
    else this.removeAttribute(name)
    return on
  }

  get id(): string {
    return this.getAttribute('id') ?? ''
  }

  set id(value: string) {
    this.setAttribute('id', value)
  }

  get className(): string {
    return this.getAttribute('class') ?? ''
  }

  set className(value: string) {
    this.setAttribute('class', value)
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled')
  }

  set disabled(on: boolean) {
    if (on) this.setAttribute('disabled', '')
    else this.removeAttribute('disabled')
  }

  get tabIndex(): number {
    const set = this.getAttribute('tabindex')
    if (set !== null) return Number(set)
    return ['button', 'input', 'a', 'select', 'textarea'].includes(this.localName) ? 0 : -1
  }

  set tabIndex(value: number) {
    this.setAttribute('tabindex', String(value))
  }

  get open(): boolean {
    return this.hasAttribute('open')
  }

  /** What a page sets on a `<details>`. */
  set open(open: boolean) {
    this.toggleAttribute('open', open)
  }

  // ── tree ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement)
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join('')
  }

  set textContent(text: string) {
    for (const node of [...this.childNodes]) node.remove()
    this.html = ''
    if (text) this.append(text)
  }

  get innerHTML(): string {
    return this.html
  }

  set innerHTML(markup: string) {
    for (const node of [...this.childNodes]) node.remove()
    this.html = markup
  }

  private adopt(nodes: readonly (FakeNode | string)[]): FakeNode[] {
    return nodes.map((node) => {
      const adopted = typeof node === 'string' ? new FakeText(this.ownerDocument, node) : node
      adopted.remove()
      return adopted
    })
  }

  append(...nodes: (FakeNode | string)[]): void {
    for (const node of this.adopt(nodes)) {
      node.parentNode = this
      this.childNodes.push(node)
    }
  }

  appendChild<T extends FakeNode>(node: T): T {
    this.append(node)
    return node
  }

  replaceChildren(...nodes: (FakeNode | string)[]): void {
    const adopted = this.adopt(nodes)
    for (const child of this.childNodes.splice(0)) child.parentNode = null
    for (const node of adopted) {
      node.parentNode = this
      this.childNodes.push(node)
    }
    this.ownerDocument.refocusIfGone()
  }

  prepend(...nodes: (FakeNode | string)[]): void {
    const adopted = this.adopt(nodes)
    for (const node of adopted) node.parentNode = this
    this.childNodes.unshift(...adopted)
  }

  before(...nodes: (FakeNode | string)[]): void {
    this.beside(0, nodes)
  }

  after(...nodes: (FakeNode | string)[]): void {
    this.beside(1, nodes)
  }

  private beside(past: 0 | 1, nodes: (FakeNode | string)[]): void {
    const parent = this.parentNode
    if (!parent) return
    const adopted = this.adopt(nodes)
    for (const node of adopted) node.parentNode = parent
    parent.childNodes.splice(parent.childNodes.indexOf(this) + past, 0, ...adopted)
  }

  contains(node: FakeNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true
    return false
  }

  /** Every element under this one, in document order. */
  descendants(): FakeElement[] {
    const found: FakeElement[] = []
    const walk = (element: FakeElement): void => {
      for (const child of element.children) {
        found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  querySelectorAll(selector: string): FakeElement[] {
    const list = parseSelectorList(selector)
    return this.descendants().filter((element) => list.some((complex) => matchesComplex(element, complex)))
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  matches(selector: string): boolean {
    return parseSelectorList(selector).some((complex) => matchesComplex(this, complex))
  }

  closest(selector: string): FakeElement | null {
    for (let at: FakeElement | null = this; at; at = at.parentNode) if (at.matches(selector)) return at
    return null
  }

  // ── events ────────────────────────────────────────────────────────────────────────────────────────────────────────

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    const at = list.indexOf(listener)
    if (at >= 0) list.splice(at, 1)
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0
  }

  dispatchEvent(event: FakeEvent): boolean {
    event.target = this
    for (let at: FakeElement | null = this; at; at = event.bubbles ? at.parentNode : null) {
      event.currentTarget = at
      for (const listener of [...(at.listeners.get(event.type) ?? [])]) {
        listener(event)
        if (event.stoppedNow) break
      }
      if (event.stopped) break
    }
    return !event.defaultPrevented
  }

  /** A click, as a tap gives one. A disabled button gets none. */
  click(init: Record<string, unknown> = {}): void {
    if (this.disabled) return
    this.dispatchEvent(new FakeEvent('click', { bubbles: true, ...init }))
  }

  focus(): void {
    if (this.disabled) return
    this.ownerDocument.moveFocus(this)
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.moveFocus(this.ownerDocument.body)
  }

  getBoundingClientRect(): { top: number, left: number, right: number, bottom: number, width: number, height: number, x: number, y: number } {
    const rect = this.rect ?? { top: 0, left: 0, width: 0, height: 0 }
    return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top }
  }

  getClientRects(): Rect[] {
    return this.rect && this.isConnected ? [this.rect] : []
  }

  // ── <dialog> and popovers ─────────────────────────────────────────────────────────────────────────────────────────

  showModal(): void {
    this.setAttribute('open', '')
  }

  close(): void {
    if (!this.open) return
    this.removeAttribute('open')
    this.dispatchEvent(new FakeEvent('close'))
  }

  showPopover(): void {
    this.popoverShown = true
  }

  hidePopover(): void {
    this.popoverShown = false
  }
}

function dataName(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
}

// ── selectors ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Compound {
  tag: string | null
  classes: string[]
  id: string | null
  attrs: { name: string, value: string | null }[]
  not: Step[][]
  lastChild: boolean
  firstChild: boolean
}

interface Step { compound: Compound, combinator: ' ' | '>' }

/** Splits on commas that aren't inside parentheses or brackets. */
function splitTop(text: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!
    if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') depth -= 1
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

function parseSelectorList(selector: string): Step[][] {
  return splitTop(selector, ',').map(parseComplex)
}

function parseComplex(text: string): Step[] {
  const steps: Step[] = []
  let combinator: ' ' | '>' = ' '
  let at = 0
  while (at < text.length) {
    while (text[at] === ' ') at += 1
    if (text[at] === '>') {
      combinator = '>'
      at += 1
      continue
    }
    let end = at
    let depth = 0
    while (end < text.length && (depth > 0 || (text[end] !== ' ' && text[end] !== '>'))) {
      if (text[end] === '(' || text[end] === '[') depth += 1
      if (text[end] === ')' || text[end] === ']') depth -= 1
      end += 1
    }
    if (end > at) steps.push({ compound: parseCompound(text.slice(at, end)), combinator })
    combinator = ' '
    at = end
  }
  return steps
}

function parseCompound(text: string): Compound {
  const compound: Compound = { tag: null, classes: [], id: null, attrs: [], not: [], lastChild: false, firstChild: false }
  const tag = /^[a-zA-Z][\w-]*|^\*/.exec(text)
  let rest = text
  if (tag) {
    compound.tag = tag[0] === '*' ? null : tag[0].toLowerCase()
    rest = text.slice(tag[0].length)
  }
  while (rest) {
    let match: RegExpExecArray | null
    if ((match = /^\.([\w-]+)/.exec(rest))) compound.classes.push(match[1]!)
    else if ((match = /^#([\w-]+)/.exec(rest))) compound.id = match[1]!
    else if ((match = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]/.exec(rest))) compound.attrs.push({ name: match[1]!, value: match[2] ?? null })
    else if ((match = /^:not\(/.exec(rest))) {
      let depth = 1
      let end = match[0].length
      while (depth > 0) {
        if (rest[end] === '(') depth += 1
        if (rest[end] === ')') depth -= 1
        end += 1
      }
      compound.not.push(...parseSelectorList(rest.slice(match[0].length, end - 1)))
      match = [rest.slice(0, end)] as unknown as RegExpExecArray
    } else if ((match = /^:last-child/.exec(rest))) compound.lastChild = true
    else if ((match = /^:first-child/.exec(rest))) compound.firstChild = true
    else throw new Error(`fake-dom: selector not supported: ${text}`)
    rest = rest.slice(match[0].length)
  }
  return compound
}

function matchesCompound(element: FakeElement, compound: Compound): boolean {
  if (compound.tag && element.localName !== compound.tag) return false
  if (compound.id && element.id !== compound.id) return false
  if (compound.classes.some((name) => !element.classList.contains(name))) return false
  for (const { name, value } of compound.attrs) {
    if (!element.hasAttribute(name)) return false
    if (value !== null && element.getAttribute(name) !== value) return false
  }
  const siblings = element.parentNode?.children ?? [element]
  if (compound.lastChild && siblings[siblings.length - 1] !== element) return false
  if (compound.firstChild && siblings[0] !== element) return false
  return compound.not.every((complex) => !matchesComplex(element, complex))
}

/** Matches right to left, against the whole tree, as a browser does even under `element.querySelectorAll`. */
function matchesComplex(element: FakeElement, steps: readonly Step[]): boolean {
  const last = steps.length - 1
  if (last < 0 || !matchesCompound(element, steps[last]!.compound)) return false
  const up = (at: FakeElement, index: number): boolean => {
    if (index < 0) return true
    const combinator = steps[index + 1]!.combinator
    const compound = steps[index]!.compound
    if (combinator === '>') {
      const parent = at.parentNode
      return !!parent && matchesCompound(parent, compound) && up(parent, index - 1)
    }
    for (let parent = at.parentNode; parent; parent = parent.parentNode) {
      if (matchesCompound(parent, compound) && up(parent, index - 1)) return true
    }
    return false
  }
  return up(element, last - 1)
}

// ── document, window, history and clock ─────────────────────────────────────────────────────────────────────────────

export class FakeClock {
  now = 0
  private nextId = 1
  private readonly timers = new Map<number, { at: number, run: () => void }>()

  setTimeout(run: () => void, ms: number): number {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { at: this.now + ms, run })
    return id
  }

  clearTimeout(id: unknown): void {
    this.timers.delete(id as number)
  }

  /** Moves the clock on by `ms`, running each timer that falls due, in order. */
  tick(ms: number): void {
    const end = this.now + ms
    for (;;) {
      let next: [number, { at: number, run: () => void }] | null = null
      for (const entry of this.timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry
      if (!next) break
      this.timers.delete(next[0])
      this.now = next[1].at
      next[1].run()
    }
    this.now = end
  }

  get pending(): number {
    return this.timers.size
  }
}

/**
 * A session history. `pushState` adds an entry at once; `back` and `go` are queued, as a browser queues them, and
 * each arrives as one `popstate` when the test calls {@link flush}.
 */
export class FakeHistory {
  readonly entries: unknown[] = [null]
  index = 0
  private readonly queued: number[] = []
  private readonly listeners: ((event: { state: unknown }) => void)[] = []

  get state(): unknown {
    return this.entries[this.index]
  }

  pushState(data: unknown, _unused: string): void {
    this.entries.splice(this.index + 1)
    this.entries.push(structuredClone(data))
    this.index += 1
  }

  back(): void {
    this.go(-1)
  }

  forward(): void {
    this.go(1)
  }

  go(delta: number): void {
    this.queued.push(delta)
  }

  addEventListener(type: 'popstate', listener: (event: { state: unknown }) => void): void {
    if (type === 'popstate') this.listeners.push(listener)
  }

  /** Delivers every queued traversal, one `popstate` each, including any queued while delivering. */
  flush(): void {
    while (this.queued.length > 0) {
      const delta = this.queued.shift()!
      const target = Math.min(this.entries.length - 1, Math.max(0, this.index + delta))
      if (target === this.index) continue
      this.index = target
      for (const listener of [...this.listeners]) listener({ state: this.state })
    }
  }

  get pendingTraversals(): number {
    return this.queued.length
  }

  /** How deep the layers on the current entry say they are. */
  get depth(): number {
    return ((this.state as Record<string, unknown> | null)?.['fpDepth'] as number | undefined) ?? 0
  }
}

export class FakeWindow {
  innerHeight = 960
  readonly visualViewport = null
  readonly clock = new FakeClock()
  private readonly listeners = new Map<string, Listener[]>()

  setTimeout(run: () => void, ms: number): number {
    return this.clock.setTimeout(run, ms)
  }

  clearTimeout(id: unknown): void {
    this.clock.clearTimeout(id)
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((one) => one !== listener))
  }

  /** An event the window itself hears, such as the tab about to close. */
  fire(type: string): FakeEvent {
    const event = new FakeEvent(type)
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
    return event
  }
}

export class FakeDocument {
  readonly documentElement: FakeElement
  readonly body: FakeElement
  activeElement: FakeElement
  defaultView: FakeWindow | null
  visibilityState: 'visible' | 'hidden' = 'visible'
  private readonly listeners = new Map<string, Listener[]>()

  constructor(options: { window?: boolean } = {}) {
    this.documentElement = new FakeElement(this, 'html')
    this.body = new FakeElement(this, 'body')
    this.documentElement.append(this.body)
    this.activeElement = this.body
    this.defaultView = options.window === false ? null : new FakeWindow()
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag)
  }

  createElementNS(namespace: string, tag: string): FakeElement {
    return new FakeElement(this, tag, namespace)
  }

  createTextNode(text: string): FakeText {
    return new FakeText(this, text)
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.matches(selector) ? this.documentElement : this.documentElement.querySelector(selector)
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector)
  }

  getElementById(id: string): FakeElement | null {
    return this.documentElement.descendants().find((element) => element.id === id) ?? null
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((one) => one !== listener))
  }

  /** A key pressed anywhere in the page, as the document hears it. */
  fire(type: string, init: Record<string, unknown> = {}): FakeEvent {
    const event = new FakeEvent(type, init)
    for (const listener of this.listeners.get(type) ?? []) listener(event)
    return event
  }

  /** The app goes to the background, or comes back. */
  show(state: 'visible' | 'hidden'): void {
    this.visibilityState = state
    for (const listener of this.listeners.get('visibilitychange') ?? []) listener(new FakeEvent('visibilitychange'))
  }

  /** Focus moves: focusout on the old element, then focusin on the new one, both bubbling. */
  moveFocus(to: FakeElement): void {
    const from = this.activeElement
    if (from === to) return
    this.activeElement = to
    from.dispatchEvent(new FakeEvent('focusout', { bubbles: true }))
    to.dispatchEvent(new FakeEvent('focusin', { bubbles: true }))
  }

  /** A browser moves focus to the body when the focused element leaves the page. */
  refocusIfGone(): void {
    if (this.activeElement !== this.body && !this.activeElement.isConnected) this.activeElement = this.body
  }
}

/** The fake, typed as the DOM the builders take. */
export function asDocument(doc: FakeDocument): Document {
  return doc as unknown as Document
}

/** An element the builders returned, back as the fake it is. */
export function fake(element: unknown): FakeElement {
  return element as FakeElement
}
