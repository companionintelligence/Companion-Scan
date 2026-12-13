/**
 * The Share menu's "Open on another device" entry (src/viewer/device-entry.ts): the link it gives names the Place on
 * screen, also when the Place was opened by itself and the page's address says nothing about it; no code is drawn for an
 * address another device cannot use; and a Place switch takes the entry out of reach until the next Place is shown.
 * Of the menu around it (src/viewer/share-menu.ts): a link with a key is blurred where it is left for a copy by hand.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/device_entry.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mountOtherDevice } from '../../../src/viewer/device-entry.ts'
import { clearCopyFallback } from '../../../src/ui/copy-text.ts'
import { mountShareMenu, SHARE_ENTRIES } from '../../../src/viewer/share-menu.ts'
import { FakeWindow, type FakeElement } from './support/fake-event-dom.ts'

/**
 * A Share menu list on an editor page at `origin`, opened as /editor, so its address names no Place. Its server has no
 * sign-in and lets no one without a key change the Place.
 */
function editorPage(t: TestContext, origin: string) {
  const doc = new FakeWindow().document
  // The entry writes a plain string beside its icon, which the fake element does not take.
  const create = doc.createElement.bind(doc)
  doc.createElement = (tag: string): FakeElement => {
    const element = create(tag)
    const append = element.append.bind(element)
    element.append = (...nodes: FakeElement[]) => append(...nodes.filter((node) => typeof node !== 'string'))
    return element
  }
  Object.assign(doc, { defaultView: { location: { origin, search: '' } } })
  const list = doc.createElement('div')
  doc.body.appendChild(list)
  Object.assign(list, { insertBefore: (node: FakeElement) => list.appendChild(node) })
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const path = new URL(String(input), origin).pathname
    if (path === '/authenticate/status') return Response.json({ enabled: false })
    return new Response('{}', { status: path.endsWith('/share') ? 403 : 200 })
  })
  return { doc, list }
}

/** Waits for the panel to be drawn: the server is asked first, and the code's encoder is loaded on first use. */
async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1000 && !done(); turn++) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('the link names the Place on screen, not the one the address would give', async (t) => {
  const { list } = editorPage(t, 'http://192.168.1.20:8000')
  const device = mountOtherDevice(list as unknown as HTMLElement, null)
  // What viewer.ts gives when the share links did not load: the Place shown, as a query.
  device.show(null, 'world=project-proj-1700000000000&project=proj-1700000000000')
  list.byClass('share-entry')[0]!.click()
  await until(() => list.byClass('share-device-url').length > 0)

  assert.equal(list.byClass('share-device-url')[0]?.textContent, 'http://192.168.1.20:8000/editor?project=proj-1700000000000')
  assert.equal(list.byClass('qr-plate').length, 1)
})

test('an address that works only on this computer gets the note that says so, and no code or link', async (t) => {
  const { list } = editorPage(t, 'http://localhost:8000')
  const device = mountOtherDevice(list as unknown as HTMLElement, null)
  device.show(null, 'world=project-p1&project=p1')
  list.byClass('share-entry')[0]!.click()
  const said = (): string => list.byClass('share-device-note')[0]?.textContent ?? ''
  await until(() => /only on this computer/.test(said()))

  assert.match(said(), /^This address works only on this computer\./)
  for (const part of ['qr-plate', 'share-device-url', 'share-device-copy']) {
    assert.equal(list.byClass(part).length, 0, `no ${part}`)
  }
})

test('a Place switch shuts the panel and leaves the entry unusable until the next Place is shown', async (t) => {
  const { doc, list } = editorPage(t, 'http://192.168.1.20:8000')
  list.id = 'share-links'
  const scope = globalThis as { document?: unknown }
  const before = scope.document
  scope.document = doc
  t.after(() => { scope.document = before })

  const menu = mountShareMenu()
  menu.apply({ viewer: 'http://192.168.1.20:8000/editor?world=project-p1&token=viewer-1' }, 'project=p1')
  const entry = doc.getElementById('share-entry-device')!
  const panel = doc.getElementById('share-device-panel')!
  entry.click()
  await until(() => list.byClass('share-device-url').length > 0)
  assert.equal(panel.hidden, false)

  // What viewer.ts calls on a switch, before the next Place's links are known.
  menu.clear()
  assert.equal(entry.disabled, true)
  assert.equal(panel.hidden, true)
  assert.equal(list.byClass('share-device-url').length, 0, 'the last Place\'s address is gone')
  assert.equal(list.byClass('share-entry-note')[0]!.textContent, 'Loading…')

  menu.apply(null, 'project=p2')
  assert.equal(entry.disabled, false)
  entry.click()
  await until(() => list.byClass('share-device-url').length > 0)
  assert.equal(list.byClass('share-device-url')[0]?.textContent, 'http://192.168.1.20:8000/editor?project=p2')
})

test('a Share entry\'s link carries its role\'s key, so the field for a copy by hand is drawn blurred', (t) => {
  const win = new FakeWindow()
  const doc = win.document
  // No clipboard, as on a plain http address, and the stand-in's browser refuses the copy command.
  Object.assign(doc, { defaultView: { navigator: {} } })
  // The menu's entries with their notes, as viewer.html has them.
  for (const { id } of SHARE_ENTRIES) {
    const entry = doc.createElement('button')
    entry.id = id
    const note = doc.createElement('small')
    note.className = 'share-entry-note'
    entry.appendChild(note)
    doc.body.appendChild(entry)
  }
  const scope = globalThis as { document?: unknown }
  const before = scope.document
  scope.document = doc
  t.after(() => {
    scope.document = before
    clearCopyFallback()
  })

  mountShareMenu().apply({ viewer: 'http://192.168.1.20:8000/editor?world=default&token=viewer-1' }, 'world=default')
  doc.getElementById('share-entry-view')!.click()
  assert.deepEqual(win.errors, [])
  assert.deepEqual(doc.body.byClass('copy-fallback').map((box) => box.className), ['copy-fallback is-secret'])
})
