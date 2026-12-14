/**
 * The top bar's menus close on a press outside them and on Escape (wireMenuDismiss, src/viewer/editor-layout.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/menu_dismiss.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { wireMenuDismiss, wireMenuPanels } from '../../../src/viewer/editor-layout.ts'
import { FakeEvent, FakeWindow } from './support/fake-event-dom.ts'

function page() {
  const win = new FakeWindow()
  const doc = win.document
  // The two lookups the wiring makes, which the stand-in DOM does not have of its own.
  Object.assign(doc, { getElementById: (id: string) => doc.body.children.find((child) => child.id === id) ?? null })
  const menu = (id: string) => {
    const details = doc.createElement('details')
    details.id = id
    const summary = doc.createElement('summary')
    const item = doc.createElement('button')
    details.append(summary, item)
    Object.assign(details, { querySelector: () => summary })
    doc.body.appendChild(details)
    return { details, summary, item }
  }
  const view = menu('view-menu')
  const share = menu('share-menu')
  const outside = doc.createElement('canvas')
  doc.body.appendChild(outside)
  wireMenuDismiss(doc as unknown as Document)
  let heard = 0
  win.addEventListener('keydown', () => { heard++ })
  const escape = (): void => { outside.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })) }
  return { doc, view, share, outside, escape, heard: () => heard, errors: win.errors }
}

test('a press outside an open menu closes it, and a press inside leaves it', () => {
  const { view, share, outside, errors } = page()
  view.details.open = true
  view.item.dispatchEvent(new FakeEvent('pointerdown'))
  assert.equal(view.details.open, true)
  share.details.open = true
  share.summary.dispatchEvent(new FakeEvent('pointerdown'))
  assert.equal(view.details.open, false, 'the other menu\'s button is outside this one')
  outside.dispatchEvent(new FakeEvent('pointerdown'))
  assert.equal(share.details.open, false)
  assert.deepEqual(errors, [])
})

test('a tap on the 3D view that only closes a menu does not also pick what is under it', () => {
  const { view, outside } = page()
  let picked = 0
  outside.addEventListener('click', () => { picked++ })
  view.details.open = true
  outside.dispatchEvent(new FakeEvent('pointerdown'))
  outside.click()
  assert.equal(picked, 0)
  outside.dispatchEvent(new FakeEvent('pointerdown'))
  outside.click()
  assert.equal(picked, 1, 'the next tap picks as before')
})

// An object's label is drawn over the 3D view and takes no press of its own: a press on it lands on the canvas, and the canvas
// picks what it finds under the click. So the rule for the 3D view is the rule for a label, whatever points at it.
for (const pointerType of ['mouse', 'touch', 'pen']) {
  test(`a ${pointerType} press on the 3D view only closes the menu: an object's label is drawn on it and takes no press`, () => {
    const { view, share, outside, errors } = page()
    let picked = 0
    outside.addEventListener('click', () => { picked++ })
    for (const menu of [view, share]) {
      menu.details.open = true
      outside.dispatchEvent(new FakeEvent('pointerdown', { pointerType, isPrimary: true }))
      outside.dispatchEvent(new FakeEvent('pointerup', { pointerType, isPrimary: true }))
      outside.dispatchEvent(new FakeEvent('click', { detail: 1 }))
      assert.equal(menu.details.open, false)
      assert.equal(picked, 0, 'the press that closed it picks nothing')
    }
    outside.dispatchEvent(new FakeEvent('pointerdown', { pointerType, isPrimary: true }))
    outside.dispatchEvent(new FakeEvent('click', { detail: 1 }))
    assert.equal(picked, 1, 'with no menu open the next press picks')
    assert.deepEqual(errors, [])
  })
}

test('a click on the 3D view with no menu open picks, press or no press before it (a key, a switch, a screen reader)', () => {
  const { outside } = page()
  let picked = 0
  outside.addEventListener('click', () => { picked++ })
  outside.dispatchEvent(new FakeEvent('click', { detail: 0 }))
  assert.equal(picked, 1)
  outside.dispatchEvent(new FakeEvent('pointerdown', { pointerType: 'touch' }))
  outside.dispatchEvent(new FakeEvent('click', { detail: 1 }))
  assert.equal(picked, 2)
})

test('only the 3D view is spared the click that follows a press that closed a menu: a button elsewhere is still pressed', () => {
  const { doc, view } = page()
  const button = doc.createElement('button')
  doc.body.appendChild(button)
  let pressed = 0
  button.addEventListener('click', () => { pressed++ })
  view.details.open = true
  button.dispatchEvent(new FakeEvent('pointerdown'))
  button.click()
  assert.equal(view.details.open, false)
  assert.equal(pressed, 1)
})

test('Escape closes an open menu and reaches nothing else; with none open it passes on', () => {
  const { doc, view, escape, heard } = page()
  view.details.open = true
  view.item.focus()
  escape()
  assert.equal(view.details.open, false)
  assert.equal(doc.activeElement, view.summary, 'the keyboard is left on the menu button')
  assert.equal(heard(), 0, 'Move mode does not also act on it')
  escape()
  assert.equal(heard(), 1)
})


// ── The panels, drawn in the top layer ───────────────────────────────────────

/** A menu with a panel that can be a popover, and the window that says how the panel is placed. */
function panels(options: { position?: string, popovers?: boolean, throws?: boolean, open?: boolean } = {}) {
  const { position = 'fixed', popovers = true, throws = false, open = false } = options
  const state = { shown: false, shows: 0, hides: 0 }
  const attributes = new Map<string, string>()
  const panel: Record<string, unknown> = {
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    hasAttribute: (name: string) => attributes.has(name),
    matches: (selector: string) => selector === ':popover-open' && state.shown,
  }
  if (popovers) {
    panel['showPopover'] = () => {
      if (throws) throw new Error('InvalidStateError')
      state.shown = true
      state.shows++
    }
    panel['hidePopover'] = () => {
      state.shown = false
      state.hides++
    }
  }
  const toggles: Array<() => void> = []
  const summary = {}
  const menu = {
    id: 'help-menu',
    open,
    querySelector: (selector: string) => selector === ':scope > :not(summary)' ? panel : summary,
    addEventListener: (type: string, fn: () => void) => { if (type === 'toggle') toggles.push(fn) },
  }
  const doc = { getElementById: (id: string) => id === 'help-menu' ? menu : null }
  const resizes: Array<() => void> = []
  const win = {
    innerWidth: 402,
    getComputedStyle: () => ({ position }),
    addEventListener: (type: string, fn: () => void) => { if (type === 'resize') resizes.push(fn) },
  }
  wireMenuPanels(doc as unknown as Document, win as unknown as Window)
  return {
    state,
    attributes,
    win,
    menu,
    /** The browser's toggle event, fired after `open` changes. */
    toggle: (to: boolean) => { menu.open = to; toggles.forEach((fn) => fn()) },
    resize: () => resizes.forEach((fn) => fn()),
  }
}

test('an open menu whose panel is fixed draws it in the top layer, which the bar that scrolls cannot clip, and lets go when it closes', () => {
  const page = panels()
  page.toggle(true)
  assert.equal(page.attributes.get('popover'), 'manual')
  assert.equal(page.state.shown, true)
  page.toggle(false)
  assert.equal(page.state.shown, false)
  assert.equal(page.attributes.has('popover'), false, 'and is an ordinary panel again')
  page.toggle(true)
  assert.equal(page.state.shows, 2)
})

test('a panel that is placed under its button, on a wide screen, is left as it is', () => {
  const page = panels({ position: 'absolute' })
  page.toggle(true)
  assert.equal(page.attributes.has('popover'), false)
  assert.equal(page.state.shows, 0)
})

test('a browser with no popovers keeps the panel as it was, and one that refuses to show it does not break the menu', () => {
  const none = panels({ popovers: false })
  none.toggle(true)
  assert.equal(none.attributes.has('popover'), false)
  const refusing = panels({ throws: true })
  assert.doesNotThrow(() => refusing.toggle(true))
  assert.equal(refusing.attributes.has('popover'), false, 'not left hidden by an attribute nothing showed')
})

test('a menu already open when this runs is placed at once, and one that is placed is not placed twice', () => {
  const early = panels({ open: true })
  assert.equal(early.state.shown, true)
  early.toggle(true)
  assert.equal(early.state.shows, 1)
})

test('a change of width closes an open menu, because the panel is placed another way; a change of height does not', () => {
  const page = panels()
  page.toggle(true)
  page.resize()
  assert.equal(page.menu.open, true, 'the bar of the browser slid away: the height changed')
  page.win.innerWidth = 874
  page.resize()
  assert.equal(page.menu.open, false)
  assert.equal(page.state.shown, false)
  assert.equal(page.attributes.has('popover'), false)
})

test('source shape: the stylesheet keeps each panel where it was put once it is a popover, and the editor wires it', () => {
  const css = readFileSync(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')
  assert.match(css, /\.page-viewer :is\(\.help-menu-panel, \.view-menu-panel, \.workspace-menu-panel\):popover-open \{ left: auto; bottom: auto; margin: 0; height: auto; \}/)
  assert.match(css, /\.page-viewer \.share-menu-panel:popover-open \{ right: auto; bottom: auto; margin: 0; height: auto; \}/)
  const layout = readFileSync(new URL('../../../src/viewer/editor-layout.ts', import.meta.url), 'utf8')
  assert.match(layout, /wireMenuDismiss\(doc\)\n  wireMenuPanels\(doc\)/)
})
