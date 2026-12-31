/**
 * /quest.html, the headset's entry to the scanner in scene mode: its inline script run against a stand-in page. It probes
 * `immersive-ar`, asks for the camera on a tap and stops the stream at once (so the prompt is answered before the
 * immersive session, which cannot wait for it), then forwards to `/?ar=webxr&xrscene=on` keeping the rest of the query.
 * A refusal says so and offers the scan without the camera. It is a Vite entry, so the build ships it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/quest_entry.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { xrSessionModeFrom } from '../../../src/ar/xr-session-features.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const HTML = read('quest.html')
// The head records the arrival in session storage. Exercise the scanner even if
// another page-wide script is added before or after the camera prompt.
const scannerScripts = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((match) => match[1]!)
  .filter((script) => script.includes('btn-start') && script.includes('xr-status'))
assert.equal(scannerScripts.length, 1, 'expected one Quest scanner entry script')
const SCRIPT = scannerScripts[0]!

interface Element {
  id: string
  hidden: boolean
  disabled: boolean
  href: string
  textContent: string
  children: unknown[]
  listeners: Record<string, Array<() => unknown>>
  addEventListener(type: string, listener: () => unknown): void
  appendChild(child: { textContent?: string }): void
}

function element(id: string, attrs: Partial<Element> = {}): Element {
  const el: Element = {
    id,
    hidden: false,
    disabled: false,
    href: '',
    textContent: '',
    children: [],
    listeners: {},
    addEventListener(type, listener) {
      ;(el.listeners[type] ??= []).push(listener)
    },
    appendChild(child) {
      el.children.push(child)
      el.textContent += child.textContent ?? ''
    },
    ...attrs,
  }
  return el
}

interface Page {
  elements: Record<string, Element>
  assigned: string[]
  cameraAsks: unknown[]
  stopped: number
  settle(): Promise<void>
}

/** Runs the page's script with `search` as its query, a browser that answers `supported`, and a camera that `camera`s. */
async function load(search: string, supported: boolean | 'throws' | 'no-xr', camera: 'allows' | 'refuses' | 'absent' = 'allows'): Promise<Page> {
  const elements: Record<string, Element> = {
    'xr-status': element('xr-status'),
    'btn-start': element('btn-start', { disabled: true }),
    'btn-skip-camera': element('btn-skip-camera', { hidden: true }),
  }
  const page: Page = { elements, assigned: [], cameraAsks: [], stopped: 0, settle: () => new Promise((resolve) => setImmediate(resolve)) }
  const navigator: Record<string, unknown> = {}
  if (supported !== 'no-xr') {
    navigator.xr = {
      isSessionSupported: async (mode: string) => {
        assert.equal(mode, 'immersive-ar')
        if (supported === 'throws') throw new Error('SecurityError')
        return supported
      },
    }
  }
  if (camera !== 'absent') {
    navigator.mediaDevices = {
      getUserMedia: async (constraints: unknown) => {
        page.cameraAsks.push(constraints)
        if (camera === 'refuses') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
        return { getTracks: () => [{ stop: () => { page.stopped++ } }, { stop: () => { page.stopped++ } }] }
      },
    }
  }
  runInNewContext(SCRIPT, {
    document: {
      getElementById: (id: string) => elements[id] ?? null,
      querySelectorAll: () => [],
      createElement: () => element('strong'),
      createTextNode: (text: string) => ({ textContent: text }),
    },
    navigator,
    location: { search, assign: (url: string) => page.assigned.push(url) },
    URLSearchParams,
    console,
  })
  await page.settle()
  return page
}

async function tap(page: Page): Promise<void> {
  for (const listener of page.elements['btn-start']!.listeners.click ?? []) await listener()
  await page.settle()
}

test('a headset with immersive-ar: the tap asks for the camera, stops it at once, and opens the scanner in scene mode with the query kept', async () => {
  const page = await load('?debug=remote&world=w-1&ar=8thwall', true)
  assert.equal(page.elements['btn-start']!.disabled, false)
  assert.match(page.elements['xr-status']!.textContent, /Ready to scan\./)
  assert.match(page.elements['xr-status']!.textContent, /Allow the camera so the scan can take photos/)
  assert.equal(page.cameraAsks.length, 0, 'nothing is asked for before the tap')
  await tap(page)
  assert.equal(page.cameraAsks.length, 1)
  // Made in the page's own realm, so compared as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(page.cameraAsks[0])), { video: { facingMode: 'environment' }, audio: false })
  assert.equal(page.stopped, 2, 'every track of the stream is stopped')
  assert.deepEqual(page.assigned, ['/?debug=remote&world=w-1&ar=webxr&xrscene=on'])
  // The address it opens is scene mode to the provider.
  assert.deepEqual(xrSessionModeFrom(page.assigned[0]!.slice(1)), { scene: true, depth: false, cameraAccess: false })
  assert.equal(page.elements['btn-skip-camera']!.href, '/?debug=remote&world=w-1&ar=webxr&xrscene=on')
})

test('a refused camera is said, with its name, and the scan without the camera is offered', async () => {
  const page = await load('?xrdepth=on', true, 'refuses')
  await tap(page)
  assert.deepEqual(page.assigned, [], 'it does not forward')
  assert.match(page.elements['xr-status']!.textContent, /The camera was not allowed \(NotAllowedError\)\./)
  assert.match(page.elements['xr-status']!.textContent, /cannot capture photos/)
  assert.equal(page.elements['btn-skip-camera']!.hidden, false)
  assert.equal(page.elements['btn-skip-camera']!.href, '/?xrdepth=on&ar=webxr&xrscene=on')
  assert.equal(page.elements['btn-start']!.disabled, false, 'it can be tried again')
})

test('no immersive-ar, a probe that throws, or no WebXR at all: guidance, and no camera prompt', async () => {
  for (const supported of [false, 'throws', 'no-xr'] as const) {
    const page = await load('', supported)
    assert.match(page.elements['xr-status']!.textContent, /not supported here/, String(supported))
    assert.equal(page.elements['btn-start']!.hidden, true)
    assert.equal(page.cameraAsks.length, 0)
  }
})

test('a browser with no camera API goes straight to the scan without one', async () => {
  const page = await load('', true, 'absent')
  assert.equal(page.elements['btn-start']!.hidden, true)
  assert.equal(page.elements['btn-skip-camera']!.hidden, false)
  assert.match(page.elements['xr-status']!.textContent, /no camera/)
})

test('the page is a Vite entry, writes the status as text, and keeps pinch-zoom', () => {
  assert.match(read('vite.config.ts'), /quest: path\.resolve\(process\.cwd\(\), 'quest\.html'\)/)
  assert.doesNotMatch(SCRIPT, /innerHTML/, 'nothing it shows is parsed as markup')
  assert.match(HTML, /<meta name="viewport" content="width=device-width, initial-scale=1\.0, viewport-fit=cover" \/>/)
  assert.match(HTML, /<link rel="stylesheet" href="\/styles\/app\.css">/, 'the styling is the shared stylesheet, not inline')
  assert.match(read('public/styles/app.css'), /html:has\(:where\(\.page-quest\)\), \.page-quest \{[^}]*touch-action: manipulation/)
})
