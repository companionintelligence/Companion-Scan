/**
 * The editor's first paint (docs/factory/31-editor-opening/0001). public/editor-start.js runs in viewer.html's head, before
 * the page is drawn. It marks the left panel open where createEditorPanels will open it, so the page is drawn once in its
 * finished layout. It can't import, so this holds it to startsOpen (src/viewer/editor-layout.ts) case by case and to the
 * queries, key and widths it copies. tests/mock-editor-opening.spec.ts paints it in Chromium.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_start.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEditorPanels, NARROW_LAYOUT_QUERY, SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY, startsOpen } from '../../../src/viewer/editor-layout.ts'
import { EDITOR_PANELS_KEY } from '../../../src/shared/storage-keys.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import { lucideBody } from '../../../src/ui/icons.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const START = readFileSync(join(ROOT, 'public/editor-start.js'), 'utf8')
const PAGE = readFileSync(join(ROOT, 'viewer.html'), 'utf8')

function win(queries: readonly string[], kept: string | null, throws = false) {
  return {
    matchMedia: (query: string) => ({ matches: queries.includes(query) }),
    localStorage: {
      getItem: (key: string) => {
        if (throws) throw new Error('storage is off')
        return key === EDITOR_PANELS_KEY ? kept : null
      },
    },
  }
}

/** Runs the script against a window and a page root and says what it marked. */
function paint(queries: readonly string[], kept: string | null, throws = false): { open: boolean, width: string | null } {
  const doc = new FakeDocument()
  new Function('window', 'document', START)(win(queries, kept, throws), doc)
  return { open: doc.documentElement.getAttribute('data-left') === 'open', width: doc.documentElement.style.getPropertyValue('--ed-left') || null }
}

const WINDOWS: ReadonlyArray<readonly string[]> = [[], [NARROW_LAYOUT_QUERY], [NARROW_LAYOUT_QUERY, SHEET_LAYOUT_QUERY], [SHORT_LAYOUT_QUERY]]
const KEPT: ReadonlyArray<string | null> = [
  null, '{}', '{"drawers":{"sidebar":"open"}}', '{"drawers":{"sidebar":"closed"}}', '{"drawers":null}', '{"drawers":{"sidebar":null}}',
  '{"drawers":{"details-drawer":"open"}}', 'not json', '5', 'null',
]

test('only a failed local editor entry may restart the page, and only before the editor runs', () => {
  const origin = 'https://scan.example'
  const entry = { tagName: 'SCRIPT', type: 'module', src: origin + '/assets/viewer-a_B-321.js' }
  let reloads = 0
  const start = () => {
    const doc = new FakeDocument()
    new Function('window', 'document', START)({
      ...win([SHEET_LAYOUT_QUERY], null),
      location: { origin, reload: () => reloads++ },
      performance: { getEntriesByType: () => [{ type: 'navigate' }] },
    }, doc)
    return doc
  }
  const doc = start()
  doc.fire('error', { isTrusted: false, target: entry })
  doc.fire('error', { isTrusted: true, target: { ...entry, src: 'https://elsewhere.example/assets/viewer-a_B-321.js' } })
  doc.fire('error', { isTrusted: true, target: { ...entry, src: origin + '/@vite/client' } })
  doc.fire('error', { isTrusted: true, target: { ...entry, type: 'text/javascript' } })
  assert.equal(reloads, 0)
  doc.fire('error', { isTrusted: true, target: entry })
  doc.fire('error', { isTrusted: true, target: entry })
  assert.equal(reloads, 1)
  const loaded = start()
  loaded.fire('DOMContentLoaded')
  loaded.fire('error', { isTrusted: true, target: entry })
  assert.equal(reloads, 1)
})

test('the first paint opens the left panel exactly where the editor will', () => {
  for (const queries of WINDOWS) {
    for (const kept of KEPT) {
      const expected = startsOpen(win(queries, kept) as unknown as Window)
      assert.equal(paint(queries, kept).open, expected, `${queries.join(' ') || 'wide'} with ${kept}`)
    }
  }
  // A browser that keeps nothing starts as a new one does.
  assert.equal(paint([], null, true).open, true)
  assert.equal(paint([NARROW_LAYOUT_QUERY], null, true).open, false)
})

test("the panel is painted as wide as it was left, within the editor's limits", () => {
  assert.equal(paint([], '{"widths":{"sidebar":360}}').width, '360px')
  assert.equal(paint([], '{"widths":{"sidebar":900}}').width, '420px')
  assert.equal(paint([], '{"widths":{"sidebar":12}}').width, '280px')
  assert.equal(paint([], '{"widths":{"sidebar":"wide"}}').width, null)
  assert.equal(paint([], '{"widths":{"sidebar":360},"drawers":{"sidebar":"closed"}}').width, null)
})

test("the script copies the editor's own queries, key and widths", () => {
  for (const copied of [SHEET_LAYOUT_QUERY, SHORT_LAYOUT_QUERY, NARROW_LAYOUT_QUERY, EDITOR_PANELS_KEY]) assert.ok(START.includes(`'${copied}'`), copied)
  const layout = readFileSync(join(ROOT, 'src/viewer/editor-layout.ts'), 'utf8')
  assert.match(layout, /const LEFT: Side = \{ least: 280, most: 420,/)
  assert.match(START, /Math\.min\(420, Math\.max\(280, wide\)\)/)
})

test('viewer.html asks for it in the head, before the page is drawn', () => {
  const head = PAGE.slice(0, PAGE.indexOf('</head>'))
  assert.match(head, /<script src="\/editor-start\.js"><\/script>/)
  assert.match(PAGE, /<body class="page-viewer is-opening">/)
})

test("once the panels are made, the mark is the editor's own", () => {
  const doc = new FakeDocument()
  for (const id of ['main-area', 'sidebar', 'details-drawer', 'home-rail', 'btn-panel', 'sidebar-reopen-tab', 'details-reopen-tab', 'details-collapse-btn', 'sidebar-close', 'sidebar-grip', 'details-grip']) {
    const element = doc.createElement(id === 'btn-panel' || id.endsWith('-tab') ? 'button' : 'div')
    element.id = id
    doc.body.append(element)
  }
  doc.documentElement.setAttribute('data-left', 'open')
  doc.documentElement.style.setProperty('--ed-left', '360px')
  const window = {
    innerWidth: 1536,
    localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: (run: () => void) => { run(); return 0 },
    dispatchEvent: () => true,
    addEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  } as unknown as Window
  createEditorPanels(() => {}, asDocument(doc), window)
  assert.equal(doc.documentElement.getAttribute('data-left'), null)
  assert.equal(doc.documentElement.style.getPropertyValue('--ed-left'), '')
})

test('each icon viewer.html draws before the script is the one the script would draw', () => {
  const icons = [...PAGE.matchAll(/<svg class="fp-icon[^"]*"([^>]*)>([\s\S]*?)<\/svg>/g)]
    .map(([, attrs, body]) => ({ name: /data-icon="([a-z0-9-]+)"/.exec(attrs!)?.[1] ?? null, body }))
  const named = icons.filter((one) => one.name !== null)
  assert.ok(named.length >= 20, `${named.length} named icons`)
  for (const { name, body } of named) assert.equal(body, lucideBody(name as Parameters<typeof lucideBody>[0]), name!)
  assert.doesNotMatch(PAGE, /<i data-icon/)
})
