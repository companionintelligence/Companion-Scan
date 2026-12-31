/**
 * The editor's two panels (src/viewer/editor-layout.ts, docs/factory/30-editor-redesign/0004): the left one open, as the
 * rail or over the view, the right one for what is picked, the edges that drag, what is remembered and how much of the
 * view each covers. tests/mock-editor-panels.spec.ts does the same in Chromium.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_panels.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createEditorPanels, keptSidebarTab, nameSidebarTab, NARROW_LAYOUT_QUERY, RAIL_PX, SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY, VIEW_MIN_PX,
} from '../../../src/viewer/editor-layout.ts'
import { EDITOR_PANELS_KEY } from '../../../src/shared/storage-keys.ts'
import { asDocument, FakeDocument, FakeEvent } from '../../support/fake-dom.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const IDS = ['main-area', 'sidebar', 'details-drawer', 'home-rail', 'btn-panel', 'sidebar-reopen-tab', 'details-reopen-tab', 'details-collapse-btn', 'sidebar-close', 'sidebar-grip', 'details-grip']

function storage(): Storage & { readonly held: Map<string, string> } {
  const held = new Map<string, string>()
  return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) } as unknown as Storage & { held: Map<string, string> }
}

/** The editor's page in a window the size of `queries`, with its panels made. */
function editor({ queries = [] as string[], wide = 1536, kept = storage() } = {}) {
  const doc = new FakeDocument()
  const el = Object.fromEntries(IDS.map((id) => {
    const element = doc.createElement(id === 'btn-panel' || id.endsWith('-tab') ? 'button' : 'div')
    element.id = id
    doc.body.append(element)
    return [id, element]
  }))
  el['home-rail']!.append(doc.createElement('button'))
  Object.defineProperty(el['main-area'], 'clientWidth', { get: () => wide })
  el['main-area']!.rect = { left: 0, top: 0, width: wide, height: 600 }
  const on = new Set(queries)
  const changes = new Map<string, (event: { matches: boolean }) => void>()
  const listeners = new Map<string, () => void>()
  let moves = 0
  const events: string[] = []
  const win = {
    innerWidth: wide,
    localStorage: kept,
    setTimeout: ((run: () => void) => { run(); return 0 }) as unknown as Window['setTimeout'],
    dispatchEvent: (event: Event) => { events.push(event.type); return true },
    addEventListener: (type: string, run: () => void) => void listeners.set(type, run),
    matchMedia: (query: string) => ({
      get matches() { return on.has(query) },
      addEventListener: (_type: string, run: (event: { matches: boolean }) => void) => void changes.set(query, run),
    }),
  } as unknown as Window
  const panels = createEditorPanels(() => { moves += 1 }, asDocument(doc), win)
  const key = (id: string, name: string) => el[id]!.dispatchEvent(new FakeEvent('keydown', { bubbles: true, key: name }))
  return {
    doc, el, panels, kept, key, events,
    moves: () => moves,
    shut: () => [el['sidebar']!.classList.contains('collapsed'), el['details-drawer']!.classList.contains('collapsed')],
    becomes: (query: string) => { on.add(query); changes.get(query)?.({ matches: true }) },
    resizeTo: (width: number) => { wide = width; listeners.get('resize')?.() },
    ctrlB: () => doc.fire('keydown', { key: 'b', ctrlKey: true }),
  }
}

test('Hide panel leaves the rail, Show panel brings the panel back, and the button never moves', () => {
  const { el, panels, moves } = editor()
  const button = el['btn-panel']!
  assert.deepEqual([button.textContent, panels.left, panels.cover()], ['Hide panel', 'open', { left: 336, right: 0 }])
  button.click()
  assert.deepEqual([button.textContent, panels.left, panels.cover()], ['Show panel', 'rail', { left: RAIL_PX, right: 0 }])
  assert.equal((el['home-rail'] as unknown as { hidden: boolean }).hidden, false)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  button.click()
  assert.deepEqual([button.textContent, panels.left], ['Hide panel', 'open'])
  assert.equal(moves(), 2, 'the view is told each time')
})

test('Ctrl+B does the same', () => {
  const page = editor()
  page.ctrlB()
  assert.equal(page.panels.left, 'rail')
  page.ctrlB()
  assert.equal(page.panels.left, 'open')
})

test('over the view the panel covers no more than the rail does, goes on its own and stays with Keep open', () => {
  const { el, panels } = editor()
  panels.setLeft('rail')
  panels.setLeft('over')
  assert.ok(el['sidebar']!.classList.contains('is-over') && !el['sidebar']!.classList.contains('collapsed'))
  assert.deepEqual([el['btn-panel']!.textContent, panels.cover().left], ['Keep open', RAIL_PX])
  assert.equal(panels.letGo(), true)
  assert.equal(panels.left, 'rail')
  assert.equal(panels.letGo(), false, 'a rail has nothing to let go of')
  panels.setLeft('over')
  el['btn-panel']!.click()
  assert.equal(panels.left, 'open')
})

test('a panel somebody closed is closed the next time, and one opened over the view is not remembered as open', () => {
  const kept = storage()
  editor({ kept }).el['btn-panel']!.click()
  const next = editor({ kept })
  assert.equal(next.panels.left, 'rail')
  next.panels.setLeft('over')
  assert.equal(editor({ kept }).panels.left, 'rail')
  next.el['btn-panel']!.click()
  assert.equal(editor({ kept }).panels.left, 'open')
})

test('the right panel is for what is picked, so it starts closed each time', () => {
  const kept = storage()
  const page = editor({ kept })
  assert.deepEqual(page.shut(), [false, true])
  page.panels.setRight(true)
  assert.deepEqual([page.shut(), page.panels.cover().right], [[false, false], 354])
  assert.deepEqual(editor({ kept }).shut(), [false, true])
  // Closing it lets go of what is picked, which the viewer does (letGoOfPicked). On a phone it only puts the sheet away.
  page.el['details-collapse-btn']!.click()
  assert.equal(page.panels.rightOpen, true)
  const phone = editor({ queries: [SHEET_LAYOUT_QUERY] })
  phone.el['details-reopen-tab']!.click()
  assert.equal(phone.panels.rightOpen, true)
  phone.el['details-collapse-btn']!.click()
  assert.equal(phone.panels.rightOpen, false)
})

test('the arrow keys move an edge within its limits, and past the narrowest the left panel is the rail', () => {
  const { el, panels, key, kept } = editor()
  key('sidebar-grip', 'ArrowRight')
  assert.equal(panels.cover().left, 352)
  assert.equal(el['sidebar-grip']!.getAttribute('aria-valuenow'), '352')
  for (let press = 0; press < 12; press += 1) key('sidebar-grip', 'ArrowRight')
  assert.equal(panels.cover().left, 420)
  assert.deepEqual(JSON.parse(kept.held.get(EDITOR_PANELS_KEY)!).widths, { sidebar: 420 })
  for (let press = 0; press < 9; press += 1) key('sidebar-grip', 'ArrowLeft')
  assert.equal(panels.cover().left, 280)
  key('sidebar-grip', 'ArrowLeft')
  assert.equal(panels.left, 'rail')
  panels.setRight(true)
  key('details-grip', 'ArrowLeft')
  assert.equal(panels.cover().right, 370, 'the right panel widens to the left')
})

test('an edge stops while the view still has what its tools need', () => {
  const { panels, key } = editor({ wide: 1100 })
  panels.setRight(true)
  for (let press = 0; press < 12; press += 1) key('sidebar-grip', 'ArrowRight')
  assert.ok(1100 - panels.cover().left - panels.cover().right >= VIEW_MIN_PX)
})

test('a window made too narrow for the panel and the view keeps the view', () => {
  const page = editor()
  page.panels.setRight(true)
  page.resizeTo(1060)
  assert.equal(page.panels.left, 'rail')
  assert.deepEqual(page.shut(), [true, false])
})

test('a narrow window starts with the rail, a phone and a short screen with both closed, and neither is remembered', () => {
  const kept = storage()
  const narrow = editor({ queries: [NARROW_LAYOUT_QUERY], kept })
  assert.deepEqual(narrow.shut(), [true, true])
  narrow.el['btn-panel']!.click()
  assert.deepEqual(editor({ queries: [NARROW_LAYOUT_QUERY], kept }).shut(), [false, true], 'opened there by hand, it is open the next time')
  for (const query of [SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY]) {
    const page = editor({ queries: [query], kept })
    assert.deepEqual(page.shut(), [true, true], query)
    page.el['sidebar-reopen-tab']!.click()
    assert.deepEqual(page.shut(), [false, true])
    assert.deepEqual(editor({ queries: [query], kept }).shut(), [true, true], query)
  }
})

test('on a phone one sheet is up at a time, covers nothing of the frame and tells the canvas once it is up', () => {
  const { el, panels, shut, events } = editor({ queries: [SHEET_LAYOUT_QUERY], wide: 390 })
  el['sidebar-reopen-tab']!.click()
  assert.deepEqual([shut(), panels.cover()], [[false, true], { left: 0, right: 0 }])
  el['details-reopen-tab']!.click()
  assert.deepEqual(shut(), [true, false])
  el['sidebar-reopen-tab']!.click()
  assert.deepEqual(shut(), [false, true])
  el['sidebar-close']!.click()
  assert.deepEqual(shut(), [true, true])
  assert.deepEqual(events, ['resize', 'resize', 'resize', 'resize'])
  el['sidebar-reopen-tab']!.click()
  el['sidebar-reopen-tab']!.click()
  assert.deepEqual(shut(), [true, true], 'its button puts it down again')
  assert.equal((el['home-rail'] as unknown as { hidden: boolean }).hidden, true, 'no rail on a phone')
})

test('a window that becomes as narrow as a phone shuts both, so one sheet does not lie over the other', () => {
  const page = editor()
  page.panels.setRight(true)
  page.becomes(SHEET_LAYOUT_QUERY)
  assert.deepEqual(page.shut(), [true, true])
  assert.deepEqual([page.el['sidebar-reopen-tab']!.getAttribute('aria-expanded'), page.el['details-reopen-tab']!.getAttribute('aria-expanded')], ['false', 'false'])
})

test('the tab is remembered and named on the button that brings a sheet back; a browser that keeps nothing starts the same', () => {
  const kept = storage()
  const { doc, el } = editor({ kept })
  el['sidebar-reopen-tab']!.append(doc.createElement('span'))
  nameSidebarTab('things', 'Things', asDocument(doc), { localStorage: kept })
  assert.deepEqual([el['sidebar-reopen-tab']!.textContent, el['sidebar-reopen-tab']!.getAttribute('aria-label')], ['Things', 'Show things'])
  assert.equal(keptSidebarTab({ localStorage: kept }), 'things')
  kept.held.set(EDITOR_PANELS_KEY, 'not json')
  assert.deepEqual([editor({ kept }).panels.left, keptSidebarTab({ localStorage: kept }), keptSidebarTab({})], ['open', null, null])
})

test('a phone keeps no tab and restores none, and still names the tab on the button that brings its sheet back', () => {
  const kept = storage()
  const on = (query: string | null) => ({ localStorage: kept, matchMedia: (asked: string) => ({ matches: asked === query }) as MediaQueryList })
  const { doc, el } = editor({ kept })
  el['sidebar-reopen-tab']!.append(doc.createElement('span'))
  nameSidebarTab('things', 'Things', asDocument(doc), on(null))
  for (const phone of [SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY]) {
    nameSidebarTab('scans', 'Scans', asDocument(doc), on(phone))
    assert.equal(el['sidebar-reopen-tab']!.textContent, 'Scans')
    assert.deepEqual([keptSidebarTab(on(null)), keptSidebarTab(on(phone))], ['things', null])
  }
})

test('the width the sheets begin at is the one the stylesheet uses', () => {
  const css = readFileSync(join(ROOT, 'public/styles/app.css'), 'utf8')
  const block = css.slice(css.indexOf('on a phone each is a sheet at the foot of the view'))
  assert.ok(block.slice(block.indexOf('@media')).startsWith(`@media ${SHEET_LAYOUT_QUERY} {`))
})
