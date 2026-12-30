/**
 * Help (src/ui/help-page.ts, G2), in the scanner's More sheet and the editor's Help menu (src/viewer/shell-menu.ts):
 * the scanning steps are the onboarding overlay's own, sign-in is told as each place does it, every control it names is
 * on the page it is opened from, and the page is drawn as text. The DOM here is a small stand-in.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/help_page.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EDITOR_ACCOUNT_ID,
  helpSections,
  NO_SIGN_IN_TEXT,
  ONBOARDING_STEPS,
  openHelp,
  SCANNER_ACCOUNT_DATA,
  signInOffered,
  type HelpPlace,
  type HelpSection,
} from '../../../src/ui/help-page.ts'
import { ACCOUNT_STATE_DATA } from '../../../src/ui/account-chip.ts'
import { actionText } from '../../../src/ui/portal-sign-in-dialog.ts'
import { WALK_COPY } from '../../../src/ui/fp/walk-copy.ts'
import { mountShellMenu } from '../../../src/viewer/shell-menu.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { asDocument, FakeDocument, FakeHistory } from '../../support/fake-dom.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const scanner = readFileSync(join(ROOT, 'index.html'), 'utf8')
/** The camera's buttons are built by src/ui/fp/camera.ts, from its words in camera-copy.ts, not written in index.html. */
const camera = readFileSync(join(ROOT, 'src/ui/fp/camera.ts'), 'utf8')
const cameraCopy = readFileSync(join(ROOT, 'src/ui/fp/camera-copy.ts'), 'utf8')
/** More during a walk is built by src/ui/fp/walk-sheets.ts, from the words in walk-copy.ts. */
const walkCopy = readFileSync(join(ROOT, 'src/ui/fp/walk-copy.ts'), 'utf8')
const homeCopy = readFileSync(join(ROOT, 'src/ui/fp/home-copy.ts'), 'utf8')
const walkSheets = readFileSync(join(ROOT, 'src/ui/fp/walk-sheets.ts'), 'utf8')
const editor = readFileSync(join(ROOT, 'viewer.html'), 'utf8')
const PLACES: HelpPlace[] = ['phone', 'desktop', 'browser']

const decode = (text: string) => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
const lineText = (section: HelpSection) => section.lines.map((line) => (line.name ? `${line.name} ${line.text}` : line.text))

test("the scanning steps are the onboarding overlay's, word for word", () => {
  const overlay = scanner.slice(scanner.indexOf('<div id="onboarding-overlay"'), scanner.indexOf('<div class="onboard-dots">'))
  const steps = [...overlay.matchAll(/<div class="onboard-title">([^<]*)<\/div>\s*<div class="onboard-desc">([^<]*)<\/div>/g)].map((match) => ({
    title: decode(match[1] ?? ''),
    points: (match[2] ?? '').split('\n').map((point) => point.replace(/^•\s*/, '').trim()).filter(Boolean),
  }))
  assert.equal(steps.length, 2, 'the overlay has two steps')
  assert.deepEqual(steps, ONBOARDING_STEPS.map((step) => ({ title: step.title, points: [...step.points] })))
  for (const place of PLACES) {
    const [scanning] = helpSections('scanner', place)
    assert.deepEqual(lineText(scanning!), [
      'Before you scan. Camera sees the room. Motion tracks where you stand. Your phone asks when you start.',
      'Walk slowly. Move steadily, camera up. Moving fast loses tracking. Coverage fills in as you go.',
    ])
  }
})

test("signing in is told as each place does it, in the sign-in screen's own words", () => {
  const signIn = (surface: 'scanner' | 'editor', place: HelpPlace) => lineText(helpSections(surface, place)[1]!).join(' ')
  const phone = { now: 0, server: '', phone: true }
  for (const surface of ['scanner', 'editor'] as const) {
    assert.equal(helpSections(surface, 'phone')[1]!.heading, 'Signing in')
    // A phone: the code, Open sign-in page, Copy code. The desktop app: the code and a QR code. Both: New code.
    for (const word of [actionText('open', phone), actionText('copy', phone), actionText('new-code', phone)]) {
      assert.ok(signIn(surface, 'phone').includes(word), `${surface} on a phone names ${word}`)
    }
    assert.ok(signIn(surface, 'desktop').includes('QR code'))
    assert.ok(signIn(surface, 'desktop').includes(actionText('new-code', phone)))
    assert.ok(!signIn(surface, 'phone').includes('QR'), 'a phone shows no QR code of its own sign-in')
    // A browser signs in on its Scan server's page: no code there.
    assert.ok(signIn(surface, 'browser').includes("Scan server's own page"))
    assert.ok(!signIn(surface, 'browser').includes('code'))
    assert.ok(signIn(surface, 'browser').includes('Sign out'))
  }
  // Where the way in is: the scanner's Settings (Account is there, ticket 0005), the editor's Account menu.
  assert.ok(signIn('scanner', 'phone').startsWith('Tap Settings at the top of Home.'))
  assert.ok(signIn('editor', 'phone').startsWith('Open Account in the top bar, then tap your account.'))
})

test('where the page offers no sign-in, Help says so, and points at no control that is not there', () => {
  for (const surface of ['scanner', 'editor'] as const) {
    for (const place of PLACES) {
      const off = helpSections(surface, place, false)[1]!
      assert.equal(off.heading, 'Signing in')
      assert.deepEqual(lineText(off), [NO_SIGN_IN_TEXT])
      assert.deepEqual(helpSections(surface, place), helpSections(surface, place, true), 'offered unless told otherwise')
    }
  }
  // The controls leave the account out too: the scanner names none (Account is in Settings), the editor's chip is gone.
  const names = (signIn: boolean) => helpSections('scanner', 'phone', signIn)[2]!.lines.map((line) => line.name)
  assert.ok(!names(true).includes('Account'))
  assert.deepEqual(names(false), names(true))
  const inEditor = (signIn: boolean) => helpSections('editor', 'browser', signIn)[2]!.lines.map((line) => line.name)
  assert.ok(inEditor(true).includes('Account'))
  assert.deepEqual(inEditor(false), inEditor(true).filter((name) => name !== 'Account'))

  // The scanner reads the state its page keeps: hidden where there is nothing to sign in to (src/ui/account-chip.ts).
  assert.equal(SCANNER_ACCOUNT_DATA, ACCOUNT_STATE_DATA)
  const page = (state: string | null) => ({
    getElementById: () => null,
    body: { dataset: (state === null ? {} : { [SCANNER_ACCOUNT_DATA]: state }) as DOMStringMap },
  })
  assert.equal(signInOffered('scanner', page('hidden')), false)
  for (const state of ['signed-out', 'signed-in', 'no-server']) assert.equal(signInOffered('scanner', page(state)), true, state)
  assert.equal(signInOffered('scanner', page(null)), true, 'not read yet: the state is on its way')
  // The editor reads its account chip, which viewer.ts removes when whoami is a 404.
  assert.match(editor, new RegExp(`<a id="${EDITOR_ACCOUNT_ID}" `))
  assert.equal(signInOffered('editor', { getElementById: () => null }), false)
  assert.equal(signInOffered('editor', { getElementById: (id: string) => (id === EDITOR_ACCOUNT_ID ? {} as unknown as HTMLElement : null) }), true)
})

test('in a phone app with no Scan server, Help leaves out what main hides there', () => {
  const controls = (server: boolean) => helpSections('scanner', 'phone', true, server)[2]!.lines
  const without = controls(false).map((line) => line.name)
  assert.deepEqual(controls(true).map((line) => line.name).filter((name) => !without.includes(name)), [WALK_COPY.photos3d])
  assert.equal(controls(false)[0]!.text, controls(true)[0]!.text, 'Scan a room is the same with or without a server')
  // Both the default photo switch and the optional recorder require a server.
  assert.match(walkSheets, /photos\.classList\.add\('is-top', 'needs-server'\)/)
  assert.match(walkSheets, /person\.classList\.add\('needs-server'\)/)

  // As the dialog draws it, in the app on its own bundle with no server saved.
  const { doc, body } = editorPage()
  const restores = [
    ['Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} }],
    ['location', { protocol: 'capacitor:', hostname: 'localhost', port: '' }],
    ['localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} }],
  ].map(([name, value]) => {
    const had = Object.getOwnPropertyDescriptor(globalThis, name as string)
    Object.defineProperty(globalThis, name as string, { value, configurable: true, writable: true })
    return () => {
      if (had) Object.defineProperty(globalThis, name as string, had)
      else delete (globalThis as unknown as Record<string, unknown>)[name as string]
    }
  })
  try {
    openHelp('scanner', doc as unknown as Document)
    const bold = body.querySelector('dialog')!.all().filter((element) => element.tagName === 'STRONG').map((element) => element.textContent)
    for (const name of [WALK_COPY.photos3d, WALK_COPY.recordPerson]) assert.ok(!bold.includes(name), `${name} is not named`)
    assert.ok(bold.includes('Capture'))
    body.querySelector('dialog')!.close()
  } finally {
    restores.forEach((put) => put())
  }
})

test("Help names More's rows in the walk's own words, and none of the rail's", () => {
  const names = helpSections('scanner', 'phone')[2]!.lines.map((line) => line.name)
  assert.ok(!names.includes(WALK_COPY.recordPerson))
  for (const word of [WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.roomOutline, WALK_COPY.checkLinesUp, WALK_COPY.tips, WALK_COPY.discard]) {
    assert.ok(names.includes(word), word)
  }
  for (const gone of ['Tag', 'Auto', 'Stream', 'Person', 'Room', 'History', '3D', 'Export', 'Switch', 'Account', 'Help']) {
    assert.ok(!names.includes(gone), `${gone} went with the rail`)
  }
})

/** The controls Help names that are one word (or one label) on the page, and how the page shows each. */
function namedOn(page: string, name: string): boolean {
  const caption = (word: string) => ['span', 'button', 'div', 'summary'].some((tag) => page.includes(`>${word}</${tag}>`))
  const label = (word: string) => new RegExp(`aria-label="${word}[":]`).test(page) || page.includes(`aria-label="${word} `)
  const button = (word: string) => new RegExp(`<button[^>]*>[^<]*${word}</button>`).test(page)
  return caption(name) || label(name) || button(name)
}

test('every control the scanner Help names is in the scanner, as its caption or its name', () => {
  for (const place of PLACES) {
    const controls = helpSections('scanner', place)[2]!
    assert.equal(controls.heading, 'The controls')
    for (const line of controls.lines) {
      const name = line.name!
      const onCamera = cameraCopy.includes(`: '${name}',`) || camera.includes(`'aria-label': '${name}'`) || walkCopy.includes(`: '${name}',`) || homeCopy.includes(`: '${name}',`)
      assert.ok(namedOn(scanner, name) || onCamera, `index.html, Home, the camera or More has ${name} (${place})`)
    }
  }
})

/**
 * The scanner controls some places never show, with the code that hides each there. index.html has them all, so the
 * test above cannot tell; this one holds each place's Help to the controls that place shows.
 */
const SHOWN_ONLY_IN: Array<{ name: string; places: HelpPlace[]; hiddenBy: Array<[file: string, code: RegExp]> }> = [
  {
    // More has the row only where the iOS plugin says RoomPlan runs: an iPhone with LiDAR, in the phone app.
    name: 'Room outline',
    places: ['phone'],
    hiddenBy: [
      ['src/ui/fp/walk-sheets.ts', /if \(deps\.roomOffered\(\)\) \{/],
      ['src/main.ts', /const roomOffered = roomModelOffered\(nativeProbe, nativeActive\)/],
    ],
  },
]

test("each place's Help names the controls that place shows, and leaves out the ones it never shows", () => {
  for (const { name, places, hiddenBy } of SHOWN_ONLY_IN) {
    for (const [file, code] of hiddenBy) assert.match(readFileSync(join(ROOT, file), 'utf8'), code, `${file} still decides where ${name} shows`)
    for (const place of PLACES) {
      const named = helpSections('scanner', place)[2]!.lines.some((line) => line.name === name)
      assert.equal(named, places.includes(place), `${place} Help ${places.includes(place) ? 'names' : 'leaves out'} ${name}`)
    }
  }
})

test('every control the editor Help names is in the editor', () => {
  const controls = helpSections('editor', 'browser')[2]!
  assert.equal(controls.heading, 'The editor')
  // "Add a thing" is "Add" on a phone: the rest of its caption is in a span of its own.
  const page = editor.replace(/<span class="is-wide">([^<]*)<\/span>/g, '$1')
  for (const line of controls.lines) {
    const name = line.name!
    // A name that ends in a full stop is a subject: "Moving around." A line may name several: "Rooms, Things, Photos and Notes".
    if (name.endsWith('.') || name === 'What you pick') continue
    for (const one of name.split(/, | and /)) assert.ok(namedOn(page, one), `viewer.html has ${one}`)
  }
})

test('Help is short: a line or two each, and plain words', () => {
  for (const surface of ['scanner', 'editor'] as const) {
    for (const place of PLACES) {
      for (const section of helpSections(surface, place)) {
        for (const line of lineText(section)) {
          assert.ok(line.split(/\s+/).length <= 40, `"${line}" is short`)
          assert.doesNotMatch(line, /\b(simply|just|easily|seamless)\b/i)
        }
      }
    }
  }
})

// ── Drawing, and the editor's menu entry ──────────────────────────────────────────────────────────────────────────────

/** A minimal element: enough of the DOM for shell-menu.ts, help-page.ts and shell-dialog.ts. */
class FakeElement {
  tagName: string
  id = ''
  className = ''
  type = ''
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  children: Array<FakeElement | string> = []
  parent: FakeElement | null = null
  listeners = new Map<string, Array<() => void>>()
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('')
  }
  set textContent(text: string) {
    this.children = [text]
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  removeAttribute(name: string) { this.attributes.delete(name) }
  append(...nodes: Array<FakeElement | string>) {
    for (const node of nodes) this.insertBefore(node, null)
  }
  insertBefore(node: FakeElement | string, before: FakeElement | null) {
    if (typeof node !== 'string') node.parent = this
    const at = before ? this.children.indexOf(before) : -1
    if (at === -1) this.children.push(node)
    else this.children.splice(at, 0, node)
  }
  closest(tag: string): FakeElement | null {
    return this.tagName === tag.toUpperCase() ? this : this.parent?.closest(tag) ?? null
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  addEventListener(type: string, run: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), run])
  }
  click() { this.listeners.get('click')?.forEach((run) => run()) }
  showModal() { this.setAttribute('open', '') }
  close() { this.listeners.get('close')?.forEach((run) => run()) }
  /** Every element under this one, in order. */
  all(): FakeElement[] {
    return this.children.flatMap((child) => (typeof child === 'string' ? [] : [child, ...child.all()]))
  }
  querySelector(selector: string): FakeElement | null {
    const className = selector.startsWith('.') ? selector.slice(1) : null
    return this.all().find((element) => (className ? element.className.split(' ').includes(className) : element.tagName === selector.toUpperCase())) ?? null
  }
}

/** The editor's Help and Account menus as viewer.html has them, with nothing else on the page. */
function editorPage() {
  const html = new FakeElement('html')
  const head = new FakeElement('head')
  const body = new FakeElement('body')
  html.append(head, body)
  const menuOf = (id: string, item: FakeElement): FakeElement => {
    const menu = new FakeElement('details')
    menu.id = id
    menu.setAttribute('open', '')
    const panel = new FakeElement('div')
    panel.className = 'ed-menu'
    panel.append(item)
    menu.append(panel)
    body.append(menu)
    return menu
  }
  const help = new FakeElement('button')
  help.id = 'editor-help-link'
  const menu = menuOf('help-menu', help)
  const chip = new FakeElement('a')
  chip.id = 'account-chip'
  const account = menuOf('account-menu', chip)
  const doc = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => html.all().find((element) => element.id === id) ?? null,
    querySelector: (selector: string) => (selector === '#account-menu .ed-menu' ? account.children[0] : null),
  }
  return { doc, menu, account, body }
}

test("More help in the editor's Help menu opens the editor's Help, outside a shell too", () => {
  const { doc, menu, account, body } = editorPage()
  mountShellMenu(doc as unknown as Document)
  assert.equal((account.children[0] as FakeElement).children.length, 1, 'outside a shell the Account menu has nothing but the account')
  doc.getElementById('editor-help-link')!.click()
  assert.equal(menu.getAttribute('open'), null, 'the menu closes')
  const dialog = body.querySelector('dialog')
  assert.ok(dialog, 'a dialog opened')
  assert.equal(dialog.querySelector('h2')?.textContent, 'Help')
  const headings = dialog.all().filter((element) => element.tagName === 'H3').map((element) => element.textContent)
  assert.deepEqual(headings, ['Scanning', 'Signing in', 'The editor'])
  const paragraphs = dialog.all().filter((element) => element.tagName === 'P').map((element) => element.textContent)
  assert.deepEqual(paragraphs, helpSections('editor', 'browser').flatMap(lineText))
  dialog.close()
  assert.equal(body.querySelector('dialog'), null, 'closing removes it')
})

test("over an editor whose account chip was removed, Help's sign-in part says there is none", () => {
  const { doc, body } = editorPage()
  doc.getElementById(EDITOR_ACCOUNT_ID)!.remove()
  openHelp('editor', doc as unknown as Document)
  const dialog = body.querySelector('dialog')!
  const paragraphs = dialog.all().filter((element) => element.tagName === 'P').map((element) => element.textContent)
  assert.ok(paragraphs.includes(NO_SIGN_IN_TEXT))
  assert.ok(!paragraphs.some((text) => text.includes('Account')), 'no pointer to an account that is not there')
  assert.deepEqual(paragraphs, helpSections('editor', 'browser', false).flatMap(lineText))
})

test('Help draws its words as text, with the control names in bold', () => {
  const { doc, body } = editorPage()
  openHelp('scanner', doc as unknown as Document)
  const dialog = body.querySelector('dialog')!
  const bold = dialog.all().filter((element) => element.tagName === 'STRONG').map((element) => element.textContent)
  assert.deepEqual(bold, helpSections('scanner', 'browser').flatMap((section) => section.lines.flatMap((line) => (line.name ? [line.name] : []))))
  const source = readFileSync(join(ROOT, 'src/ui/help-page.ts'), 'utf8')
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/)
})

test('the scanner opens Help from More', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  assert.match(main, /tips: \(\) => openHelp\('scanner', document, backStack\(\)\),/, 'on the back stack, so Back closes it')
})

test('during a walk Back closes Help before the walk asks to leave and Help\'s own Close takes its entry with it', async () => {
  const fakeDoc = new FakeDocument({ window: false })
  const doc = asDocument(fakeDoc)
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  // The walk's own entry, which asks Leave this scan?
  let asked = 0
  stack.push({ close: () => {}, ask: () => { asked += 1; return false } })

  const help = openHelp('scanner', doc, stack)
  assert.equal(stack.depth, 2)
  stack.back()
  history.flush()
  assert.equal(help.open, false)
  assert.equal(fakeDoc.body.querySelector('dialog'), null, 'Help is closed and gone')
  assert.equal(asked, 0, 'the walk did not ask')
  assert.equal(stack.depth, 1)

  const again = openHelp('scanner', doc, stack)
  assert.equal(stack.depth, 2)
  ;(fakeDoc.body.querySelector('dialog .cs-icon-btn') as unknown as { click(): void }).click()
  history.flush()
  assert.equal(again.open, false)
  assert.equal(stack.depth, 1, 'Close took its entry off the history')
  stack.back()
  history.flush()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(asked, 1, 'the next Back reaches the walk')
})
