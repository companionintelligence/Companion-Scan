/**
 * Your places asks the server for its places each time it opens from Home, so a place deleted or made elsewhere since
 * Home last read them drops off or shows (K-750, Companion-Scan#956). Over a walk's camera it shows the list Home holds.
 *
 * Home (createHomeScreen) runs on the stand-in document, in the Android app, against a stand-in Scan server with
 * sign-in off (tests/support/hub-login.ts). The server's list of places is changed between reads, as the editor or
 * another phone changes it.
 *
 * Every address and name is made up. Run: node --no-warnings --test tests/unit/node/home_places_reread.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { saveServerAddress } from '../../../src/shared/api-base.ts'
import type { Home } from '../../../src/ui/fp/home.ts'
import { checkServer } from '../../../src/ui/server-setting.ts'
import type { Project } from '../../../src/world/types.ts'
import { asDocument, FakeEvent, type FakeDocument } from '../../support/fake-dom.ts'
import { open, SCAN, settle, standInScan } from '../../support/hub-login.ts'

// Share's codes sit on the vendored QR encoder, which Node cannot strip. No test here reads a code.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../qr-code.ts' && context.parentURL?.endsWith('/src/ui/fp/code-plate.ts')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export function qrCodeSvg() { return "" }'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { createHomeScreen } = await import('../../../src/ui/fp/home-screen.ts')
type HomeScreenOptions = Parameters<typeof createHomeScreen>[0]

const place = (projectId: string, name: string): Project =>
  ({ projectId, name, areas: [{ areaId: `${projectId}-hall`, name: 'Hall', kind: 'room' }] }) as unknown as Project
const HOME = place('p-home', 'Home')
const SHOP = place('p-shop', 'Corner shop')
const STUDIO = place('p-studio', 'Studio')

/** Home in the Android app over a server whose places are `listed`, read again on every request. */
function homeOver(listed: { places: Project[] }, more: Partial<HomeScreenOptions> = {}) {
  const asked: string[] = []
  const world = (projectId: string) => ({ worldId: `project-${projectId}`, projectId, scans: [] })
  const scan = standInScan(false)
  const doc: FakeDocument = open({
    login: false, signIn: false, app: 'android',
    scan: (path, init) => {
      const [route] = path.split('?') as [string]
      asked.push(route)
      if (route === '/projects') return Promise.resolve(Response.json(listed.places, { headers: { 'access-control-allow-origin': init.headers.get('origin') ?? '*' } }))
      const id = /^\/projects\/([^/]+)\/world$/.exec(route)?.[1]
      if (id) return Promise.resolve(Response.json(world(id), { headers: { 'access-control-allow-origin': init.headers.get('origin') ?? '*' } }))
      return scan(path, init)
    },
  })
  saveServerAddress(SCAN)
  let selected: Project | null = HOME
  const nothing = () => undefined
  const screen = createHomeScreen({
    doc: asDocument(doc),
    home: { update: nothing, drawFloors: nothing, notice: nothing } as unknown as Home,
    selected: () => selected, select: (next) => { selected = next }, noServer: () => false,
    server: () => ({ online: true, addressCanChange: true, address: SCAN }), checkServer: () => checkServer(SCAN),
    live: () => true, rebuilds: async () => 'unknown', serverName: () => 'scan', waiting: async () => [],
    sendNewPlace: async () => null, patch: async () => null, putPlace: async () => null, remove: async () => null,
    openEditor: nothing, headset: async () => false,
    ...more,
  })
  /** The names on the cards of Your places, the sheet open now. */
  const cards = (): string[] => {
    const open = doc.querySelectorAll('dialog').filter((dialog) => dialog.hasAttribute('open') && !dialog.classList.contains('is-closing') && dialog.querySelector('.fp-place-list'))
    assert.equal(open.length, 1, 'Your places is open, once')
    return open[0]!.querySelectorAll('.fp-place-name').map((name) => name.textContent.trim())
  }
  return { doc, screen, asked, cards, get selected() { return selected } }
}

/** Escape on Your places, which is Back. */
const closeSwitcher = (doc: FakeDocument): void => {
  const sheet = doc.querySelectorAll('dialog').find((dialog) => dialog.hasAttribute('open') && !dialog.classList.contains('is-closing') && dialog.querySelector('.fp-place-list'))
  assert.ok(sheet, 'Your places is open')
  sheet.dispatchEvent(new FakeEvent('cancel', { cancelable: true }))
}

test('Your places drops a place deleted on the server and lists one made there, each time it opens', async () => {
  const listed = { places: [HOME, SHOP] }
  const home = homeOver(listed)
  await home.screen.refresh()

  home.screen.openSwitcher()
  await settle()
  assert.deepEqual(home.cards(), ['Home', 'Corner shop'])
  closeSwitcher(home.doc)
  await settle()

  // The editor deletes Corner shop and another phone makes Studio.
  listed.places = [STUDIO, HOME]
  const before = home.asked.filter((route) => route === '/projects').length
  home.screen.openSwitcher()
  await settle()
  assert.equal(home.asked.filter((route) => route === '/projects').length, before + 1, 'opening the list asks for the places')
  assert.deepEqual(home.cards(), ['Studio', 'Home'], 'Corner shop is gone and Studio is listed')
  assert.equal(home.selected?.projectId, HOME.projectId, 'Home stays on the place it shows')
})

test('Your places opened over a walk\'s camera shows the list Home holds and asks for nothing', async () => {
  const listed = { places: [HOME, SHOP] }
  let walking = false
  const home = homeOver(listed, { startingWalk: () => walking })
  await home.screen.refresh()

  walking = true
  listed.places = [HOME]
  const before = home.asked.filter((route) => route === '/projects').length
  home.screen.openSwitcher()
  await settle()
  assert.equal(home.asked.filter((route) => route === '/projects').length, before, 'no read of the places during a walk')
  assert.deepEqual(home.cards(), ['Home', 'Corner shop'])
})

test('opening Your places while it is open asks for nothing more', async () => {
  const home = homeOver({ places: [HOME, SHOP] })
  await home.screen.refresh()
  home.screen.openSwitcher()
  await settle()
  const before = home.asked.filter((route) => route === '/projects').length
  home.screen.openSwitcher()
  await settle()
  assert.equal(home.asked.filter((route) => route === '/projects').length, before)
})

test('when the place Home shows is the one deleted, opening Your places leaves it as a restart does', async () => {
  const listed = { places: [HOME, SHOP] }
  const home = homeOver(listed, { placeToOpen: async (places) => places[0] ?? null })
  await home.screen.refresh()
  assert.equal(home.selected?.projectId, HOME.projectId)

  listed.places = [SHOP]
  home.screen.openSwitcher()
  await settle()
  // Home lets go of the place, as it does on any read that no longer lists it, then opens the one a restart would.
  assert.equal(home.selected?.projectId, SHOP.projectId, 'Home moves to a place the server lists')
  const listedHome = home.doc.querySelectorAll('dialog')
    .filter((dialog) => dialog.hasAttribute('open') && !dialog.classList.contains('is-closing'))
    .flatMap((dialog) => dialog.querySelectorAll('.fp-place-name').map((name) => name.textContent.trim()))
  assert.equal(listedHome.includes('Home'), false, 'no open sheet still offers the deleted place')
})
