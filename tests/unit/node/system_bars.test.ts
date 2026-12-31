/**
 * The phone's status bar over the app's pages (src/ui/system-bars.ts, #957): dark icons where a pale page lies under it,
 * light ones over everything else. What is really at the top edge is a hit test, so tests/mock-system-bars.spec.ts asks a
 * browser about Home, Settings, a menu, a sheet and a walk.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { afterEach, beforeEach } from 'node:test'
import { asDocument, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'
import { followSystemBars } from '../../../src/ui/system-bars.ts'

const g = globalThis as Record<string, unknown>

/** What the page watches, and the change it is told of. */
class FakeObserver {
  static last: FakeObserver | null = null
  readonly watched: Array<{ on: unknown, options: unknown }> = []
  readonly changed: () => void
  constructor(changed: () => void) {
    this.changed = changed
    FakeObserver.last = this
  }
  observe(on: unknown, options: unknown): void { this.watched.push({ on, options }) }
}

let sent: Array<{ style: string, bar: string }> = []

/** A phone app on `platform`, whose page has `theme` and, on Android, `inset` px of status bar over it. */
function phone(platform: 'android' | 'ios', theme: 'light' | 'dark', inset: number | null) {
  g['Capacitor'] = {
    isNativePlatform: () => true,
    getPlatform: () => platform,
    Plugins: { SystemBars: { setStyle: async (options: { style: string, bar: string }) => { sent.push(options) } } },
  }
  const fake = new FakeDocument()
  const doc = asDocument(fake)
  fake.documentElement.setAttribute('data-theme', theme)
  if (inset !== null) fake.documentElement.style.setProperty('--safe-area-inset-top', `${inset}px`)
  let top: FakeElement | null = null
  Object.assign(fake, { elementFromPoint: () => top })
  const layer = (className: string): FakeElement => {
    const element = fake.createElement('div')
    element.classList.add(className)
    const inner = fake.createElement('span')
    element.append(inner)
    fake.body.append(element)
    return inner
  }
  return {
    fake,
    doc,
    /** Puts something of `className` under the bar, and tells the page it changed. */
    show(className: string): void {
      top = layer(className)
      FakeObserver.last?.changed()
    },
    changed: () => FakeObserver.last?.changed(),
  }
}

const styles = () => sent.map((one) => one.style)

beforeEach(() => {
  sent = []
  FakeObserver.last = null
  g['MutationObserver'] = FakeObserver
})
afterEach(() => {
  delete g['Capacitor']
  delete g['MutationObserver']
})

test('a pale page gets dark icons, and the camera, a sheet\'s shade and the dark theme get light ones', () => {
  for (const platform of ['android', 'ios'] as const) {
    sent = []
    const app = phone(platform, 'light', platform === 'android' ? 24 : null)
    followSystemBars(app.doc)
    assert.deepEqual(sent, [{ style: 'DARK', bar: 'StatusBar' }], 'said as the page loads: the last page may have left dark ones')
    app.show('fp-page')
    app.show('fp-page')
    assert.deepEqual(styles(), ['DARK', 'LIGHT'], 'Home, then Settings over it, said once')
    app.show('fp-sheet')
    app.show('fp-page')
    app.show('fp-stage')
    assert.deepEqual(styles(), ['DARK', 'LIGHT', 'DARK', 'LIGHT', 'DARK'])
    app.show('fp-page')
    app.fake.documentElement.setAttribute('data-theme', 'dark')
    app.changed()
    assert.equal(styles().at(-1), 'DARK', platform)
  }
})

test('a menu shades nothing, so the icons stay as the page has them', () => {
  const app = phone('android', 'light', 24)
  app.show('fp-page')
  followSystemBars(app.doc)
  app.show('fp-menu-layer')
  assert.deepEqual(styles(), ['LIGHT'])
})

test('an older Android WebView, which starts below the bar, keeps light icons on the app\'s dark window', () => {
  const app = phone('android', 'light', null)
  followSystemBars(app.doc)
  app.show('fp-page')
  app.fake.documentElement.style.setProperty('--safe-area-inset-top', '0px')
  app.changed()
  assert.deepEqual(styles(), ['DARK'])
  // Capacitor writes the height once it has measured the bar.
  app.fake.documentElement.style.setProperty('--safe-area-inset-top', '24px')
  app.changed()
  assert.deepEqual(styles(), ['DARK', 'LIGHT'])
})

test('it watches the theme, the insets and what opens on the page, and only in a phone app', () => {
  const app = phone('android', 'light', 24)
  followSystemBars(app.doc)
  assert.deepEqual(FakeObserver.last?.watched, [
    { on: app.fake.documentElement, options: { attributeFilter: ['data-theme', 'style'] } },
    { on: app.fake.body, options: { childList: true } },
  ])
  FakeObserver.last = null
  delete g['Capacitor']
  followSystemBars(app.doc)
  assert.equal(FakeObserver.last, null, 'a browser has no such bar')
})

test('Help and tips and Past scans, which open by a class alone, give the icons back as they close', () => {
  const app = phone('android', 'light', 24)
  const layers = ['onboarding-overlay', 'history-drawer'].map((id) => {
    const layer = app.fake.createElement('div')
    layer.id = id
    app.fake.body.append(layer)
    return layer
  })
  app.show('fp-page')
  followSystemBars(app.doc)
  assert.deepEqual(styles(), ['LIGHT'])
  for (const layer of layers) {
    // As a browser does: the page hears only of what it watches.
    const watched = FakeObserver.last?.watched.find(({ on }) => on === layer)
    assert.deepEqual(watched?.options, { attributeFilter: ['class'] }, layer.id)
  }
})

test('both of the app\'s pages follow it, from the start', () => {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  assert.match(read('src/main.ts'), /\n {2}followTheme\(\)\n {2}followSystemBars\(\)\n/)
  // The editor and the 3D view are dark: opened from a pale Home, they take the light icons back.
  assert.match(read('src/viewer/viewer.ts'), /\nregisterPWA\(\)\n(?:\/\/.*\n)*followSystemBars\(\)\n/)
})
