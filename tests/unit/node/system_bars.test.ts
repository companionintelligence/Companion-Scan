// The Android app's status bar icons follow what is under them (#957): dark over a light page the WebView draws beneath
// the bar, light over the camera, the 3D view, a dark page, or a page that starts below the bar.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { barStyleFor, CLEAR_LAYERS, followSystemBars, SYSTEM_BARS_SETTLE_MS, type BarStyle } from '../../../src/ui/system-bars.ts'

/** An element whose nearest `.fp-page` or `.fp-stage` ancestor is `surface`, or none. It is in no clear layer. */
function el(surface: 'fp-page' | 'fp-stage' | null): Element {
  const found = surface ? { classList: { contains: (name: string) => name === surface } } : null
  return { closest: (selector: string) => (selector === CLEAR_LAYERS ? null : found) } as unknown as Element
}

/** A page's More menu or the line-up's match sheet: a modal layer over the whole screen with a clear backdrop. */
function clearLayer(): Element {
  return { closest: (selector: string) => (selector === CLEAR_LAYERS ? {} : null) } as unknown as Element
}

type Top = 'fp-page' | 'fp-stage' | 'clear' | null

test('dark icons only over a light-theme page drawn under the bar', () => {
  assert.equal(barStyleFor('light', el('fp-page'), 24), 'LIGHT')
  assert.equal(barStyleFor('dark', el('fp-page'), 24), 'DARK', 'a dark page')
  assert.equal(barStyleFor('light', el('fp-stage'), 24), 'DARK', 'the camera and the 3D view stay dark in both themes')
  assert.equal(barStyleFor('light', el(null), 24), 'DARK', "today's screens carry no surface class and stay dark")
  assert.equal(barStyleFor('light', null, 24), 'DARK', 'nothing hit')
  assert.equal(barStyleFor('light', el('fp-page'), 0), 'DARK', 'an older WebView: the page starts below the bar, on the dark window')
  assert.equal(barStyleFor('light', el('fp-page'), Number.NaN), 'DARK', 'no inset written')
  assert.equal(barStyleFor(null, el('fp-page'), 24), 'DARK', 'no theme yet')
})

function harness(start: { theme: string; inset: string; top: Top }) {
  const attrs = new Map<string, string>([['data-theme', start.theme]])
  const vars = new Map<string, string>([['--safe-area-inset-top', start.inset]])
  let top = start.top
  const root = {
    getAttribute: (name: string) => attrs.get(name) ?? null,
    style: { getPropertyValue: (name: string) => vars.get(name) ?? '' },
  }
  const doc = { documentElement: root, body: {}, elementFromPoint: () => (top === 'clear' ? clearLayer() : el(top)) } as unknown as Document
  const sent: BarStyle[] = []
  const plugin = { setStyle: async ({ style }: { style: BarStyle }) => { sent.push(style) } }
  const timers = new Map<number, () => void>()
  let next = 1
  const listeners = new Map<string, Set<() => void>>()
  const win = {
    innerWidth: 400,
    setTimeout: (fn: () => void, ms: number) => {
      assert.equal(ms, SYSTEM_BARS_SETTLE_MS)
      timers.set(next, fn)
      return next++
    },
    clearTimeout: (id: number) => timers.delete(id),
    addEventListener: (type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
  }
  const observed: { target: unknown; options: MutationObserverInit }[] = []
  let notify = (): void => {}
  let disconnected = false
  class Observer {
    constructor(callback: () => void) {
      notify = callback
    }
    observe(target: unknown, options: MutationObserverInit) {
      observed.push({ target, options })
    }
    disconnect() {
      disconnected = true
    }
  }
  return {
    doc, plugin, win, sent, observed, root, timers, listeners,
    Observer: Observer as unknown as typeof MutationObserver,
    disconnected: () => disconnected,
    set(theme: string, inset: string, at: Top) {
      attrs.set('data-theme', theme)
      vars.set('--safe-area-inset-top', inset)
      top = at
    },
    mutate() {
      notify()
    },
    flush() {
      const due = [...timers.values()]
      timers.clear()
      for (const fn of due) fn()
    },
    fire(type: string) {
      for (const fn of listeners.get(type) ?? []) fn()
    },
  }
}

test('followSystemBars sets the style now, again after a burst of changes, and only when it changes', () => {
  const h = harness({ theme: 'light', inset: '24px', top: 'fp-page' })
  const stop = followSystemBars(h.doc, h.plugin, h.win as unknown as Window, h.Observer)
  assert.deepEqual(h.sent, ['LIGHT'], 'Home in light mode, at once')
  assert.deepEqual(h.observed.map((o) => o.options.attributeFilter), [['data-theme', 'style'], ['class', 'hidden', 'inert']])
  assert.equal(h.observed[0]!.target, h.root)
  assert.equal(h.observed[1]!.options.subtree, true)
  assert.equal(h.observed[1]!.options.childList, true)

  // A walk starts: Home goes and the camera is on top. Many changes, one check.
  h.set('light', '24px', null)
  h.mutate()
  h.mutate()
  h.mutate()
  assert.equal(h.timers.size, 1, 'one check for the burst')
  h.flush()
  assert.deepEqual(h.sent, ['LIGHT', 'DARK'])

  // Nothing changed under the bar: nothing is sent.
  h.mutate()
  h.flush()
  assert.deepEqual(h.sent, ['LIGHT', 'DARK'])

  // Back on Home, then Settings > Appearance > Dark.
  h.set('light', '24px', 'fp-page')
  h.mutate()
  h.flush()
  h.set('dark', '24px', 'fp-page')
  h.mutate()
  h.flush()
  assert.deepEqual(h.sent, ['LIGHT', 'DARK', 'LIGHT', 'DARK'])

  // Light again, then the page leaves: the next page starts at the configured DARK.
  h.set('light', '24px', 'fp-page')
  h.fire('resize')
  h.flush()
  h.fire('pagehide')
  assert.deepEqual(h.sent, ['LIGHT', 'DARK', 'LIGHT', 'DARK', 'LIGHT', 'DARK'])
  h.fire('pageshow')
  h.flush()
  assert.deepEqual(h.sent.at(-1), 'LIGHT', 'back from the back/forward cache')

  h.mutate()
  stop()
  assert.equal(h.disconnected(), true)
  assert.equal(h.timers.size, 0, 'a pending check is dropped')
  assert.equal([...h.listeners.values()].every((set) => set.size === 0), true)
})

test('a clear menu or match sheet over a light page keeps the dark icons the page asked for', () => {
  const h = harness({ theme: 'light', inset: '24px', top: 'fp-page' })
  followSystemBars(h.doc, h.plugin, h.win as unknown as Window, h.Observer)
  assert.deepEqual(h.sent, ['LIGHT'])
  // More opens: its layer covers the screen and the page shows through it.
  h.set('light', '24px', 'clear')
  h.mutate()
  h.flush()
  assert.deepEqual(h.sent, ['LIGHT'], 'the pale page is still what is under the bar')
  // It closes over the page it opened on.
  h.set('light', '24px', 'fp-page')
  h.mutate()
  h.flush()
  assert.deepEqual(h.sent, ['LIGHT'])

  // Over the camera the clear layer keeps the light icons.
  const camera = harness({ theme: 'light', inset: '24px', top: 'fp-stage' })
  followSystemBars(camera.doc, camera.plugin, camera.win as unknown as Window, camera.Observer)
  camera.set('light', '24px', 'clear')
  camera.mutate()
  camera.flush()
  assert.deepEqual(camera.sent, ['DARK'])
})

test('the clear layers are the ones app.css draws with a transparent backdrop', () => {
  const css = readFileSync('public/styles/app.css', 'utf8')
  const layers = CLEAR_LAYERS.split(', ')
  assert.deepEqual(layers, ['.fp-menu-layer', '.line-up-match-sheet'])
  for (const layer of layers) {
    assert.match(css, new RegExp(`\\.page-scan ${layer.replace('.', '\\.')}::backdrop \\{ background: transparent; \\}`), layer)
  }
})

test('an older WebView keeps light icons: the page starts below the bar', () => {
  const h = harness({ theme: 'light', inset: '0px', top: 'fp-page' })
  followSystemBars(h.doc, h.plugin, h.win as unknown as Window, h.Observer)
  assert.deepEqual(h.sent, ['DARK'])
})

test('outside the Android app nothing is followed', () => {
  const h = harness({ theme: 'light', inset: '24px', top: 'fp-page' })
  const stop = followSystemBars(h.doc, null, h.win as unknown as Window, h.Observer)
  stop()
  assert.deepEqual(h.sent, [])
  assert.equal(h.observed.length, 0)
})

test('a refused setStyle is kept quiet', async () => {
  const h = harness({ theme: 'light', inset: '24px', top: 'fp-page' })
  const refusing = { setStyle: () => Promise.reject(new Error('not implemented')) }
  followSystemBars(h.doc, refusing, h.win as unknown as Window, h.Observer)
  await new Promise((resolve) => setImmediate(resolve))
})

test('the scanner and the line-up view follow the bar beside the theme', () => {
  const main = readFileSync('src/main.ts', 'utf8')
  assert.match(main, /followTheme\(\)\n\s*\/\/ In the Android app the status bar's icons follow what is under them[^\n]*\n\s*followSystemBars\(\)/)
  const viewer = readFileSync('src/viewer/viewer.ts', 'utf8')
  assert.match(viewer, /document\.body\.classList\.add\('page-scan', 'line-up-body'\)\n\s*followTheme\(\)\n\s*followSystemBars\(\)/)
  // capacitor.config.ts keeps light icons as the start, for the pages that don't follow.
  assert.match(readFileSync('mobile/capacitor.config.ts', 'utf8'), /SystemBars: \{ style: 'DARK' \}/)
})
