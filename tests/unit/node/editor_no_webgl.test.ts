/**
 * In a browser with WebGL off or missing, the editor never opened: three's renderer threw "Error creating WebGL
 * context." at the top of the start-up, the spinner kept turning and the grey rows waiting for the place stayed, with
 * nothing saying why. Explore in the same browser says "3D could not load. Try the floor plan." Now the editor says why
 * before its start-up stops.
 *
 * viewer.ts touches the DOM when it loads, so its functions are read from the source and run against the fake DOM, as
 * picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_no_webgl.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { asDocument, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts with its types stripped, from its `function` line to the brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** The parts of viewer.html the editor shows while a place opens, as the page has them before anything is read. */
function openingPage(): { doc: FakeDocument; at: (id: string) => FakeElement } {
  const doc = new FakeDocument()
  const add = (parent: FakeElement, tag: string, attributes: Record<string, string> = {}): FakeElement => {
    const element = doc.createElement(tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    parent.append(element)
    return element
  }
  const name = add(doc.body, 'span', { id: 'toolbar-project-name' })
  add(name, 'span', { class: 'ed-wait' })
  const rooms = add(doc.body, 'div', { id: 'rooms-list', 'aria-busy': 'true' })
  add(add(rooms, 'div', { class: 'ed-row' }), 'span', { class: 'ed-wait' })
  add(add(doc.body, 'nav', { id: 'home-rail' }), 'span', { class: 'ed-wait is-thumb' })
  const overlay = add(doc.body, 'div', { id: 'loading-overlay', class: 'visible' })
  add(overlay, 'div', { class: 'spinner' })
  add(overlay, 'span', { id: 'loading-text' })
  const placeholder = add(doc.body, 'div', { id: 'viewer-placeholder', class: 'is-hidden' })
  add(placeholder, 'div', { id: 'viewer-placeholder-text' })
  add(placeholder, 'div', { id: 'viewer-placeholder-hint' })
  add(doc.body, 'canvas', { id: 'viewer-canvas' })
  return { doc, at: (id) => doc.getElementById(id)! }
}

test('without WebGL the spinner and the grey rows give way to why the editor can\'t open', () => {
  const { doc, at } = openingPage()
  const THREE = {
    WebGLRenderer: class {
      constructor() {
        throw new Error('Error creating WebGL context.')
      }
    },
  }
  const initRenderer = new Function(
    'document', 'THREE',
    `let renderer
    ${viewerFunction('showLoading')}
    ${viewerFunction('setText')}
    ${viewerFunction('showPlaceholder')}
    ${viewerFunction('showNoWebGl')}
    ${viewerFunction('initRenderer')}
    return initRenderer`,
  )(asDocument(doc), THREE) as () => void

  // The start-up still stops where it did: nothing after the renderer can run without it.
  assert.throws(initRenderer, /Error creating WebGL context\./)
  assert.equal(at('loading-overlay').classList.contains('visible'), false, 'no spinner')
  assert.equal(at('viewer-placeholder').classList.contains('is-hidden'), false)
  assert.equal(at('viewer-placeholder').classList.contains('is-failed'), true)
  assert.equal(at('viewer-placeholder').getAttribute('role'), 'alert')
  assert.equal(at('viewer-placeholder-text').textContent, 'This browser can\'t show 3D')
  assert.equal(at('viewer-placeholder-hint').textContent,
    'WebGL is off or not supported here. Turn on hardware acceleration in the browser\'s settings, or open the editor in another browser.')
  assert.equal(at('toolbar-project-name').textContent, 'No Place open')
  assert.equal(at('rooms-list').children.length, 0)
  assert.equal(at('rooms-list').hasAttribute('aria-busy'), false)
  assert.deepEqual(doc.querySelectorAll('.ed-wait'), [], 'no grey bar is left waiting')
})

test('source shape: only making the renderer is caught; the start-up begins with it', () => {
  const init = viewerFunction('initRenderer')
  assert.match(init, /try \{\n\s+renderer = new THREE\.WebGLRenderer\(\{ canvas, antialias: true, alpha: false \}\)\n\s+\} catch \(error\) \{\n(?:\s*\/\/[^\n]*\n)*\s+showNoWebGl\(\)\n\s+throw error\n\s+\}/)
  assert.ok(VIEWER.includes('\ninitRenderer()\ninitStitchTools()\n'), 'the boot calls it first, as before')
})
