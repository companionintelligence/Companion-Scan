/// <reference lib="dom" />
/**
 * EA-07: on a plain http address a page has no navigator.clipboard, so the copy buttons threw and did nothing. The copy
 * helper (src/ui/copy-text.ts) has the browser copy from a selected field instead, and where that is refused too, leaves
 * the text selected on the page for the person to copy. It says "copied" only when something was written. A field that
 * holds a link with a key is drawn blurred, which the buttons that copy such a link have to ask for.
 *
 *   node --test tests/unit/server/editor_copy_text.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { clearCopyFallback, COPY_BY_HAND, copyText } from '../../../src/ui/copy-text.ts'
import { FakeWindow } from '../node/support/fake-event-dom.ts'

/** What the helper uses of a page: elements in a list, one selection, one copy event. */
class Element {
  children: Element[] = []
  parent: Element | null = null
  readonly attributes = new Map<string, string>()
  readonly listeners = new Map<string, () => void>()
  className = ''
  textContent = ''
  value = ''
  rows = 0
  readOnly = false
  spellcheck = true
  type = ''
  innerHTML = ''
  selected = ''
  focused = 0
  readonly tag: string
  readonly ownerDocument: FakeDocument
  constructor(tag: string, ownerDocument: FakeDocument) {
    this.tag = tag
    this.ownerDocument = ownerDocument
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  addEventListener(type: string, listener: () => void) { this.listeners.set(type, listener) }
  append(...nodes: Element[]) { for (const node of nodes) { node.parent = this; this.children.push(node) } }
  after(node: Element) {
    const list = this.parent!.children
    node.parent = this.parent
    list.splice(list.indexOf(this) + 1, 0, node)
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
  focus() { this.focused += 1; this.ownerDocument.activeElement = this }
  select() { this.selected = this.value }
  setSelectionRange() {}
}

interface Browser {
  /** navigator.clipboard.writeText, or none at all, as on a plain http address. */
  writeText?: (text: string) => Promise<void>
  /** What execCommand('copy') does: copy (answer yes and fire the event), say yes and fire nothing, or refuse. */
  command: 'copies' | 'yes-without-event' | 'refuses'
}

class FakeDocument {
  readonly body = new Element('body', this)
  activeElement: Element | null = null
  /** What reached the clipboard. */
  clipboard: string | null = null
  commands = 0
  private copyListener: ((event: unknown) => void) | null = null
  readonly defaultView: { navigator: { clipboard?: { writeText: (text: string) => Promise<void> } } }
  readonly browser: Browser
  constructor(browser: Browser) {
    this.browser = browser
    this.defaultView = { navigator: browser.writeText ? { clipboard: { writeText: browser.writeText } } : {} }
  }
  createElement(tag: string) { return new Element(tag, this) }
  addEventListener(_type: string, listener: (event: unknown) => void) { this.copyListener = listener }
  removeEventListener() { this.copyListener = null }
  execCommand() {
    this.commands += 1
    if (this.browser.command === 'refuses') return false
    if (this.browser.command === 'copies') {
      this.copyListener?.({ clipboardData: { setData: (_type: string, text: string) => { this.clipboard = text } }, preventDefault() {} })
    }
    return true
  }
}

function page(browser: Browser) {
  const doc = new FakeDocument(browser)
  const button = doc.createElement('button')
  doc.body.append(button)
  doc.activeElement = button
  const copy = (text: string, secret?: boolean) => copyText(text, { after: button as unknown as HTMLElement, secret })
  const fields = () => doc.body.children.filter((child) => child.className.startsWith('copy-fallback'))
  return { doc, button, copy, fields }
}

const LINK = 'http://192.168.1.20:5173/editor?world=default&token=viewer-1'

test('a secure page copies with the Clipboard API and puts nothing on the page', async () => {
  const written: string[] = []
  const p = page({ writeText: async (text) => { written.push(text) }, command: 'refuses' })
  assertEquals(await p.copy(LINK), 'copied')
  assertEquals(written, [LINK])
  assertEquals([p.fields().length, p.doc.commands], [0, 0])
})

test('a plain http page, with no navigator.clipboard, still copies and gives the focus back', async () => {
  const p = page({ command: 'copies' })
  assertEquals(await p.copy(LINK), 'copied')
  assertEquals(p.doc.clipboard, LINK)
  assertEquals(p.fields().length, 0, 'the field used for the copy is gone')
  assert(p.button.focused > 0 && p.doc.activeElement === p.button, 'the focus is back on the button')
})

test('a clipboard that refuses is tried by the command next', async () => {
  const p = page({ writeText: () => Promise.reject(new Error('NotAllowedError')), command: 'copies' })
  assertEquals(await p.copy(LINK), 'copied')
  assertEquals(p.doc.clipboard, LINK)
})

test('when nothing can copy, the text is left on the page, selected, under the button', async () => {
  for (const command of ['refuses', 'yes-without-event'] as const) {
    const p = page({ command })
    assertEquals(await p.copy('line one\nline two\nline three'), 'selected', command)
    assertEquals(p.doc.clipboard, null)
    const [box] = p.fields()
    assert(box && p.doc.body.children.indexOf(box) === p.doc.body.children.indexOf(p.button) + 1, `${command}: after the button`)
    const [note, field, close] = box.children
    assertEquals(note!.textContent, COPY_BY_HAND)
    assertEquals([field!.value, field!.selected, field!.rows, field!.readOnly], ['line one\nline two\nline three', 'line one\nline two\nline three', 3, true])
    assertEquals(box.className, 'copy-fallback')
    close!.listeners.get('click')!()
    assertEquals(p.fields().length, 0, 'closed')
    assert(p.doc.activeElement === p.button, 'and the focus is back on the button')
    clearCopyFallback()
  }
})

test('one field at a time, blurred for a key, and clearCopyFallback takes it off', async () => {
  const p = page({ command: 'refuses' })
  await p.copy(LINK, true)
  await p.copy(LINK, true)
  assertEquals(p.fields().map((box) => box.className), ['copy-fallback is-secret'])
  clearCopyFallback()
  assertEquals(p.fields().length, 0)
})

/** A page with no clipboard whose browser refuses the copy command, so every copy leaves its field on the page. */
function refusingPage() {
  const win = new FakeWindow()
  const doc = win.document
  Object.assign(doc, { defaultView: { navigator: {} } })
  const fields = () => doc.body.byClass('copy-fallback').map((box) => box.className)
  return { doc, fields, errors: win.errors }
}

// viewer.ts draws the role rows and the phone-scan link with their own copy buttons, and node cannot load it.
test('the viewer\'s own copy buttons for a share link ask for the blurred field too', (t) => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const from = viewer.indexOf('\nfunction bindCopyLink(')
  assert(from !== -1, 'viewer.ts declares bindCopyLink')
  const source = stripTypeScriptTypes(viewer.slice(from + 1, viewer.indexOf('\n}\n', from) + 3))
  const bindCopyLink = new Function('copyText', `${source}return bindCopyLink`)(copyText) as (button: unknown, url: string) => void

  const { doc, fields, errors } = refusingPage()
  t.after(clearCopyFallback)
  const row = doc.createElement('div')
  const button = doc.createElement('button')
  row.appendChild(button)
  doc.body.appendChild(row)
  bindCopyLink(button, LINK)
  button.click()
  assertEquals(errors, [])
  assertEquals(fields(), ['copy-fallback is-secret'])
})
