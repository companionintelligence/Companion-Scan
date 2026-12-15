/**
 * The screen half of the re-anchor flow (WP-09b, src/ar/reanchor-banner.ts): one element that asks, drawn since wave 29's
 * ticket 0010 as a bottom sheet for the frame-shift question (A25c1) and as a card with the mark's stored photo for the
 * check (A25c2, A25c3). It also reports the canvas taps a check waits for. A check starts from More's Check it lines up row (wave
 * 29's A14), which the walk's tests cover.
 *
 * Driven against a small stand-in for the document (the standard calls the view makes and nothing else), as
 * wp-calibration-modal.test.ts does for the calibration card. What it cannot say is how the banner looks or whether a
 * thumb can reach a button: the Playwright spec tests/mock-reanchor.spec.ts runs the real one on a phone-sized screen.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-09b-banner.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BANNER_ID,
  createReanchorView,
  type ReanchorViewOptions,
} from '../../../src/ar/reanchor-banner.ts'
import * as copy from '../../../src/ar/reanchor-copy.ts'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The banner's rules, as the stylesheet carries them: its section of public/styles/app.css, up to the next component's. */
const STYLESHEET = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../public/styles/app.css'), 'utf8')
const REANCHOR_CSS = (() => {
  const start = STYLESHEET.indexOf('/* ===== COMPONENT: reanchor-banner ===== */')
  assert.notEqual(start, -1, 'the stylesheet has a reanchor banner section')
  const end = STYLESHEET.indexOf('/* ===== COMPONENT:', start + 1)
  return STYLESHEET.slice(start, end === -1 ? undefined : end)
})()
import type { Prompt } from '../../../src/ar/reanchor-flow.ts'
import { settle } from './support/reanchor-rig.ts'

// ── A stand-in for the document ─────────────────────────────────────────────────────────────────────

type Listener = (event: unknown) => void

class FakeNode {
  readonly tag: string
  id = ''
  className = ''
  hidden = false
  textContent = ''
  children: FakeNode[] = []
  parent: FakeNode | null = null
  attributes = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  constructor(tag: string) {
    this.tag = tag
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
  appendChild(child: FakeNode): FakeNode {
    child.parent = this
    this.children.push(child)
    return child
  }
  remove(): void {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  fire(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }
  click(): void {
    this.fire('click')
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | null {
    if (predicate(this)) return this
    for (const child of this.children) {
      const found = child.find(predicate)
      if (found) return found
    }
    return null
  }
  all(predicate: (node: FakeNode) => boolean): FakeNode[] {
    return [...(predicate(this) ? [this] : []), ...this.children.flatMap((child) => child.all(predicate))]
  }
}

class FakeDocument {
  readonly head = new FakeNode('head')
  readonly body = new FakeNode('body')
  createElement(tag: string): FakeNode {
    return new FakeNode(tag)
  }
  getElementById(id: string): FakeNode | null {
    return this.head.find((node) => node.id === id) ?? this.body.find((node) => node.id === id)
  }
}

class FakeCanvas extends FakeNode {
  rect = { left: 10, top: 20, width: 400, height: 800 }
  constructor() {
    super('canvas')
  }
  getBoundingClientRect(): typeof this.rect {
    return this.rect
  }
}

function setup(options: Pick<ReanchorViewOptions, 'loadPhoto'> = {}) {
  const doc = new FakeDocument()
  const canvas = new FakeCanvas()
  const taps: Array<[number, number]> = []
  let checks = 0
  const view = createReanchorView({ canvas: canvas as unknown as HTMLCanvasElement, doc: doc as unknown as Document, ...options })
  view.bind({ check: () => { checks++ }, tap: (x, y) => { taps.push([x, y]) } })
  return {
    doc,
    canvas,
    view,
    taps,
    checks: () => checks,
    banner: () => doc.getElementById(BANNER_ID),
    buttons: () => doc.getElementById(BANNER_ID)?.all((node) => node.tag === 'button') ?? [],
    photo: () => doc.getElementById(BANNER_ID)!.find((node) => node.className === 'reanchor-photo')!,
    img: () => doc.getElementById(BANNER_ID)!.find((node) => node.tag === 'img') as (FakeNode & { src?: string }),
  }
}

const prompt = (over: Partial<Prompt> = {}): Prompt => ({
  kind: 'interruption',
  text: copy.SHIFT_TITLE,
  detail: copy.SHIFT_BODY,
  actions: [],
  ...over,
})

// ── Nothing until it is needed ──────────────────────────────────────────────────────────────────────

test('a view that has shown nothing has added nothing to the page: no markup, nothing in the head, no listener', () => {
  const s = setup()
  s.view.hidePrompt()
  s.view.setCheckButton({ visible: false })
  assert.equal(s.doc.body.children.length, 0)
  assert.equal(s.doc.head.children.length, 0)
  assert.equal(s.canvas.listeners.size, 0)
})

test('the first prompt builds the banner, injects no stylesheet, and listens to the canvas', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  assert.ok(s.banner())
  assert.equal(s.doc.head.children.length, 0, 'the rules are in the page stylesheet: nothing is injected')
  assert.deepEqual([...s.canvas.listeners.keys()].sort(), ['pointerdown', 'touchstart'])
  s.view.showPrompt(prompt())
  s.view.hidePrompt()
  assert.equal(s.doc.head.children.length, 0, 'still nothing injected')
  assert.equal(s.doc.body.children.length, 1, 'and one banner')
})

test('a second view on the same page adds no stylesheet either', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  const again = createReanchorView({ canvas: s.canvas as unknown as HTMLCanvasElement, doc: s.doc as unknown as Document })
  again.showPrompt(prompt())
  assert.equal(s.doc.head.children.length, 0)
})

test('Check it lines up is a row of More, so the view draws no control of its own for it', () => {
  const s = setup()
  s.view.setCheckButton({ visible: true })
  assert.equal(s.doc.body.children.length, 0)
  assert.equal(s.canvas.listeners.size, 0)
})

// ── The banner ──────────────────────────────────────────────────────────────────────────────────────

test('a prompt writes its words and buttons in order and shows the banner as an alert', () => {
  const s = setup()
  const ran: string[] = []
  s.view.showPrompt(prompt({
    actions: [
      { id: 'keep', label: copy.KEEP_GOING_LABEL, run: () => ran.push('keep') },
      { id: 'reanchor', label: copy.REANCHOR_LABEL, run: () => ran.push('reanchor') },
    ],
  }))
  const banner = s.banner()!
  assert.equal(banner.hidden, false)
  assert.equal(banner.getAttribute('role'), 'alert')
  assert.equal(banner.getAttribute('data-kind'), 'interruption')
  assert.equal(banner.getAttribute('aria-busy'), 'false')
  assert.equal(banner.find((node) => node.className === 'reanchor-text')!.textContent, copy.SHIFT_TITLE)
  const detail = banner.find((node) => node.className === 'reanchor-detail')!
  assert.equal(detail.textContent, copy.SHIFT_BODY)
  assert.equal(detail.hidden, false)
  assert.deepEqual(s.buttons().map((button) => [button.textContent, button.getAttribute('data-primary'), button.getAttribute('type')]), [
    [copy.KEEP_GOING_LABEL, 'false', 'button'],
    [copy.REANCHOR_LABEL, 'false', 'button'],
  ])
  for (const button of s.buttons()) {
    assert.equal(button.className, 'fp-btn is-block is-camera is-secondary', 'the sheet\'s two choices are the same size and weight')
  }
  s.buttons()[1]!.click()
  s.buttons()[0]!.click()
  assert.deepEqual(ran, ['reanchor', 'keep'])
})

test('the primary action is marked as one, in its attribute and in the kit\'s button class', () => {
  const s = setup()
  s.view.showPrompt(prompt({
    kind: 'closure',
    text: 'Your tap landed 42 cm from mark 1. Parts of this walk have shifted.',
    detail: undefined,
    actions: [
      { id: 'reanchor', label: copy.REANCHOR_LABEL, primary: true, run: () => {} },
      { id: 'keep', label: copy.KEEP_GOING_LABEL, run: () => {} },
    ],
  }))
  assert.deepEqual(s.buttons().map((button) => [button.textContent, button.getAttribute('data-primary'), button.className]), [
    [copy.REANCHOR_LABEL, 'true', 'fp-btn is-block is-camera is-primary'],
    [copy.KEEP_GOING_LABEL, 'false', 'fp-btn is-block is-camera is-secondary'],
  ])
})

test('the frame-shift question and saving the part are a sheet with a grab handle; the check is a card', () => {
  const s = setup()
  const sheets: Prompt['kind'][] = ['interruption', 'saving', 'save-failed']
  const cards: Prompt['kind'][] = ['tap-landmark', 'tap-heading', 'closure', 'suggest']
  for (const kind of sheets) {
    s.view.showPrompt(prompt({ kind }))
    assert.equal(s.banner()!.getAttribute('data-shape'), 'sheet', kind)
  }
  for (const kind of cards) {
    s.view.showPrompt(prompt({ kind }))
    assert.equal(s.banner()!.getAttribute('data-shape'), 'card', kind)
  }
  const grab = s.banner()!.find((node) => node.className.split(' ').includes('fp-sheet-grab'))
  assert.ok(grab, 'the kit\'s grab handle, which the card\'s rule hides')
  assert.equal(grab!.getAttribute('aria-hidden'), 'true', 'a handle that drags nothing is not announced')
  assert.equal(s.banner()!.children[0], grab, 'at the top of the sheet')
})

test('a prompt with no detail hides the line, and a busy one says so', () => {
  const s = setup()
  s.view.showPrompt(prompt({ detail: undefined, busy: true }))
  const detail = s.banner()!.find((node) => node.className === 'reanchor-detail')!
  assert.equal(detail.hidden, true)
  assert.equal(detail.textContent, '')
  assert.equal(s.banner()!.getAttribute('aria-busy'), 'true')
})

test('a new prompt replaces the old one\'s buttons, and hiding takes them and the banner down', () => {
  const s = setup()
  s.view.showPrompt(prompt({ actions: [{ id: 'a', label: 'A', run: () => {} }, { id: 'b', label: 'B', run: () => {} }] }))
  s.view.showPrompt(prompt({ kind: 'closure', actions: [{ id: 'done', label: copy.KEEP_GOING_LABEL, run: () => {} }] }))
  assert.deepEqual(s.buttons().map((button) => button.textContent), [copy.KEEP_GOING_LABEL])
  assert.equal(s.banner()!.getAttribute('data-kind'), 'closure')
  s.view.hidePrompt()
  assert.equal(s.banner()!.hidden, true)
  assert.deepEqual(s.buttons(), [])
})

test('words are written as text, never as markup', () => {
  const s = setup()
  s.view.showPrompt(prompt({ text: '<img src=x onerror=alert(1)>', detail: '“north <b>door</b>”' }))
  assert.equal(s.banner()!.find((node) => node.className === 'reanchor-text')!.textContent, '<img src=x onerror=alert(1)>')
  assert.equal(s.banner()!.all((node) => node.tag === 'b').length, 0)
  // The one image is the mark's photo, which the view builds itself, inside its own figure and with no source yet.
  const images = s.banner()!.all((node) => node.tag === 'img')
  assert.equal(images.length, 1)
  assert.equal(images[0]!.parent, s.photo())
  assert.equal((images[0] as FakeNode & { src?: string }).src, undefined)
})

// ── The mark's photo ────────────────────────────────────────────────────────────────────────────────

test('a prompt about a mark shows its stored photo beside the words; one about the walk shows none', async () => {
  const asked: string[] = []
  const s = setup({ loadPhoto: async (mark) => {
    asked.push(mark)
    return `https://photos.test/${mark}.jpg`
  } })
  s.view.showPrompt(prompt({ kind: 'tap-landmark', text: copy.TAP_MARK_1_TEXT, detail: undefined, photo: 'landmark' }))
  assert.equal(s.photo().hidden, true, 'hidden until the photo is there')
  await settle()
  assert.deepEqual(asked, ['landmark'])
  assert.equal(s.img().src, 'https://photos.test/landmark.jpg')
  assert.equal(s.photo().hidden, false)
  assert.ok(s.img().getAttribute('alt'), 'the image says what it is')

  s.view.showPrompt(prompt({ kind: 'tap-landmark', text: copy.TAP_MARK_1_TEXT, detail: copy.READING_TAP_TEXT, busy: true, photo: 'landmark' }))
  assert.equal(s.photo().hidden, false, 'the same mark\'s photo stays while its tap is read')
  await settle()
  assert.deepEqual(asked, ['landmark'], 'and is not loaded again')

  s.view.showPrompt(prompt({ kind: 'tap-heading', text: copy.TAP_MARK_2_TEXT, photo: 'heading' }))
  await settle()
  assert.deepEqual(asked, ['landmark', 'heading'])
  assert.equal(s.img().src, 'https://photos.test/heading.jpg')

  s.view.showPrompt(prompt())
  assert.equal(s.photo().hidden, true, 'the sheet is about the walk, not a mark')
})

test('a mark with no photo, a photo that fails to load and a view with no loader all show none', async () => {
  for (const loadPhoto of [async () => null, async () => { throw new Error('offline') }, undefined]) {
    const s = setup(loadPhoto ? { loadPhoto } : {})
    s.view.showPrompt(prompt({ kind: 'tap-landmark', text: copy.TAP_MARK_1_TEXT, photo: 'landmark' }))
    await settle()
    assert.equal(s.photo().hidden, true)
    assert.equal(s.img().src, undefined)
  }
})

test('a photo that answers after another prompt asked for another mark is dropped and its blob is let go', async () => {
  const answers: Array<(url: string) => void> = []
  const s = setup({ loadPhoto: () => new Promise((resolve) => { answers.push(resolve) }) })
  const revoked: string[] = []
  const revoke = URL.revokeObjectURL
  URL.revokeObjectURL = (url: string) => { revoked.push(url) }
  try {
    s.view.showPrompt(prompt({ kind: 'tap-landmark', text: copy.TAP_MARK_1_TEXT, photo: 'landmark' }))
    s.view.showPrompt(prompt({ kind: 'tap-heading', text: copy.TAP_MARK_2_TEXT, photo: 'heading' }))
    answers[1]!('blob:heading')
    await settle()
    answers[0]!('blob:landmark')
    await settle()
    assert.equal(s.img().src, 'blob:heading', 'the late answer did not replace the photo now asked for')
    assert.deepEqual(revoked, ['blob:landmark'])
    // A photo that replaces a shown blob lets the old one go.
    s.view.showPrompt(prompt({ kind: 'closure', text: 'Your tap landed 6 cm from mark 1. It\'s lined up.', photo: 'landmark' }))
    answers[2]!('blob:landmark-again')
    await settle()
    assert.equal(s.img().src, 'blob:landmark-again')
    assert.deepEqual(revoked, ['blob:landmark', 'blob:heading'])
  } finally {
    URL.revokeObjectURL = revoke
  }
})

// ── Taps ────────────────────────────────────────────────────────────────────────────────────────────

/** A canvas event with no preventDefault: calling it would throw, and the tap belongs to whoever else listens. */
const touch = (clientX: number, clientY: number, count = 1) => ({ targetTouches: Array.from({ length: count }, () => ({ clientX, clientY })) })

test('a single-finger touch is reported as normalised canvas coordinates', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  s.canvas.fire('touchstart', touch(210, 420))
  s.canvas.fire('touchstart', touch(10, 20))
  s.canvas.fire('touchstart', touch(410, 820))
  assert.deepEqual(s.taps, [[0.5, 0.5], [0, 0], [1, 1]])
})

test('a pinch is not a tap, and a touch with no point is not one either', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  s.canvas.fire('touchstart', touch(210, 420, 2))
  s.canvas.fire('touchstart', { targetTouches: [] })
  assert.deepEqual(s.taps, [])
})

test('a mouse or controller press is a tap, and the pointer event a touch makes beside its touch event is not a second one', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  s.canvas.fire('pointerdown', { pointerType: 'mouse', clientX: 110, clientY: 220 })
  s.canvas.fire('pointerdown', { pointerType: 'touch', clientX: 110, clientY: 220 })
  assert.deepEqual(s.taps, [[0.25, 0.25]])
})

test('a canvas with no size reports nothing: a tap there would divide by zero', () => {
  const s = setup()
  s.view.showPrompt(prompt())
  s.canvas.rect = { left: 0, top: 0, width: 0, height: 800 }
  s.canvas.fire('touchstart', touch(5, 5))
  s.canvas.rect = { left: 0, top: 0, width: 400, height: 0 }
  s.canvas.fire('pointerdown', { pointerType: 'mouse', clientX: 5, clientY: 5 })
  assert.deepEqual(s.taps, [])
})

// ── The rules ───────────────────────────────────────────────────────────────────────────────────────

const BASE = `.page-scan #${BANNER_ID}`
const SHEET = `${BASE}[data-shape="sheet"]`
const CARD = `${BASE}[data-shape="card"]`

/** The declarations of one rule, found by its exact selector: a rule for another selector does not stand in for it. */
function declarations(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css)
  assert.ok(found, `a rule for ${selector}`)
  return found![1]!
}

/** The pixel lengths in a calc(), added up. */
const pixels = (text: string): number => [...text.matchAll(/(\d+)px/g)].reduce((sum, match) => sum + Number(match[1]), 0)

/** A phone on its side: 390 px tall, under the 520 px the banner's short-screen rule was written for before wave 29. */
const SHORT_SCREEN_PX = 390

test('the rules keep the camera tappable around the banner, and a hidden banner really is hidden', () => {
  assert.match(declarations(REANCHOR_CSS, BASE), /pointer-events: auto/, 'the banner takes pointer events itself')
  assert.equal(declarations(REANCHOR_CSS, `${BASE}[hidden]`).trim(), 'display: none;')
  for (const part of ['reanchor-detail', 'reanchor-photo']) {
    assert.equal(declarations(REANCHOR_CSS, `${BASE} .${part}[hidden]`).trim(), 'display: none;', part)
  }
  assert.doesNotMatch(REANCHOR_CSS, /inset: 0|top: 0;[^}]*bottom: 0/, 'it is not a full-screen layer, which would swallow every tap on the camera')
  // The sheet dims the camera with its own shadow, which takes no taps. No layer is laid over the camera for it.
  assert.match(declarations(REANCHOR_CSS, SHEET), /box-shadow: 0 0 0 100vmax var\(--scan-scrim\)/)
})

test('a thumb can hit the banner\'s buttons: the kit\'s camera button, held to its own rules', () => {
  // The view gives every button `fp-btn is-block is-camera` (above). A 44 px rule for something else must not stand in.
  const minHeight = (selector: string): number => Number(/min-height: (\d+)px/.exec(declarations(STYLESHEET, selector))?.[1])
  assert.ok(minHeight('.page-scan .fp-btn') >= 44, `.fp-btn is ${minHeight('.page-scan .fp-btn')} px`)
  assert.ok(minHeight('.page-scan .fp-btn.is-camera') >= 44, `.fp-btn.is-camera is ${minHeight('.page-scan .fp-btn.is-camera')} px`)
  assert.match(declarations(STYLESHEET, '.page-scan .fp-btn.is-block'), /width: 100%/, 'as wide as the sheet or the card')
})

test('no rail narrows the banner on a phone and the card ends above the footprint and the well', () => {
  assert.match(declarations(REANCHOR_CSS, SHEET), /left: 0; right: 0; bottom: 0;/, 'the sheet runs edge to edge at the foot, over the well: recording is held while it is open')
  assert.match(declarations(REANCHOR_CSS, CARD), /left: 12px; right: 12px;/, 'the card keeps the camera\'s 12 px margins: nothing runs down the right edge to stop short of')
  // The camera's own rules: the footprint panel's foot and height (the shutter sits beside it) and the coach's top.
  const panel = declarations(STYLESHEET, '.page-scan .fp-cam-panel')
  const panelTop = Number(/bottom: calc\(var\(--fp-cam-bottom\) \+ (\d+)px\)/.exec(panel)![1]) + Number(/[^-]height: (\d+)px/.exec(panel)![1])
  const coachTop = pixels(/top: calc\(([^;]*)\);/.exec(declarations(STYLESHEET, '.page-scan .fp-coach'))![1]!)
  const card = declarations(REANCHOR_CSS, CARD)
  const cardTop = pixels(/top: calc\(([^;]*)\);/.exec(card)![1]!)
  const cardLeaves = pixels(/max-height: calc\(100dvh([^;]*)\);/.exec(card)![1]!) - cardTop
  assert.ok(cardTop > coachTop, `the card starts ${cardTop} px down, under the coach at ${coachTop} px`)
  assert.ok(cardLeaves > panelTop, `the card's lower edge is at least ${cardLeaves} px up and the footprint's upper edge ${panelTop}`)
})

test('the banner sits below the calibration overlay, so the two never fight for the same place on the screen', () => {
  const banner = Number(/#reanchor-banner \{[^}]*z-index: (\d+)/.exec(REANCHOR_CSS)?.[1])
  assert.ok(banner > 0 && banner < 40, `z-index ${banner}: the calibration overlay (index.html #project-calibration) is 40`)
})

test('a long question scrolls its words inside the sheet and keeps its buttons in view; a long answer scrolls inside the card', () => {
  assert.match(declarations(REANCHOR_CSS, BASE), /display: flex; flex-direction: column/, 'a column, so the words can give way and the buttons cannot')
  assert.match(declarations(REANCHOR_CSS, SHEET), /max-height: 60dvh/, 'never taller than most of the screen')
  const ask = declarations(REANCHOR_CSS, `${SHEET} .reanchor-ask`)
  assert.match(ask, /overflow-y: auto/, 'the words are what scrolls')
  assert.match(ask, /min-height: 0/, 'a flex child that may shrink below its text')
  assert.match(declarations(REANCHOR_CSS, `${BASE} .reanchor-actions`), /flex: none/, 'the buttons do not shrink')
  const card = declarations(REANCHOR_CSS, CARD)
  assert.match(card, /max-height: calc\(100dvh /)
  assert.match(card, /overflow-y: auto/, 'what does not fit scrolls inside the card')
  assert.ok(REANCHOR_CSS.indexOf(`${BASE}[hidden]`) > REANCHOR_CSS.indexOf(`${BASE} {`), 'display: flex does not show a hidden banner: the attribute rule is the more specific one and comes later')
})

test('on a screen too short for it, a phone on its side, the sheet sits at the foot over the capture button and its buttons fit', () => {
  const sheet = declarations(REANCHOR_CSS, SHEET)
  assert.match(sheet, /bottom: 0;/, 'not held up above the capture button: nothing is added while a choice is open')
  const height = (Number(/max-height: (\d+)dvh/.exec(sheet)![1]) / 100) * SHORT_SCREEN_PX
  const button = Number(/min-height: (\d+)px/.exec(declarations(STYLESHEET, '.page-scan .fp-btn.is-camera'))![1])
  // The grab handle (20 px), the actions' padding (12 px above and below) and gap (8 px) and two buttons.
  const chrome = 20 + 2 * 12 + 8 + 2 * button
  assert.ok(height > chrome, `the sheet is ${height} px on a ${SHORT_SCREEN_PX} px screen and its handle and buttons take ${chrome}`)
})

test('on a screen too short for it, a phone on its side, the check card still has room for its words', () => {
  // Under 520 px the card starts under the top row and takes the rest of the screen: its own rule for short screens.
  const short = /@media \(max-height: (\d+)px\) \{\s*\.page-scan #reanchor-banner\[data-shape="card"\] \{([^}]*)\}/.exec(REANCHOR_CSS)
  assert.ok(short, 'the card has a rule for short screens')
  assert.ok(Number(short[1]) > SHORT_SCREEN_PX, `the rule is for screens under ${short[1]} px, and a phone on its side is ${SHORT_SCREEN_PX}`)
  const card = `${declarations(REANCHOR_CSS, CARD)}\n${short[2]}`
  assert.match(short[2]!, /top: calc\(var\(--fp-cam-top\) \+ 62px\);/, 'under the top row')
  const room = SHORT_SCREEN_PX - pixels(/max-height: calc\(100dvh([^;]*)\);/.exec(short[2]!)![1]!)
  const padding = 2 * Number(/padding: (\d+)px;/.exec(card)![1])
  assert.ok(
    room > padding,
    `the card's max-height on a ${SHORT_SCREEN_PX} px screen is ${room} px and its padding ${padding} px: nothing is left for the ask, the mark's photo or the buttons`,
  )
})
