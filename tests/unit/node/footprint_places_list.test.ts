/**
 * Your places asks the server for its places each time it opens (A08, docs/factory/29-footprint-redesign/0004): one deleted
 * in the editor or on another phone goes, one made there is listed, and neither needs the app to start again (#956).
 *
 * Home's own screen (src/ui/fp/home-screen.ts) runs in a fake DOM (tests/support/fake-dom.ts) against a stand-in server.
 * tests/mock-footprint-home.spec.ts opens the same sheet in Chromium. Every name is made up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_places_list.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHomeScreen, type HomeScreen } from '../../../src/ui/fp/home-screen.ts'
import type { Home, HomeState } from '../../../src/ui/fp/home.ts'
import type { Project } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)) }

const place = (projectId: string, name: string): Project =>
  ({ projectId, name, floors: [], areas: [{ areaId: `${projectId}-room`, name: 'Room', kind: 'room' }], createdAt: 1, updatedAt: 1 }) as unknown as Project

/** One lined-up room with two things in it. */
const worldOf = (projectId: string) => ({
  worldId: `project-${projectId}`, projectId, jobs: [], editPatches: [], things: [1, 2].map((n) => ({ thingId: `${projectId}-${n}`, areaId: `${projectId}-room` })),
  scans: [{ scanId: `${projectId}-scan`, filename: `${projectId}.glb`, areaId: `${projectId}-room`, capturedAt: '2026-12-29T10:00:00Z', calibrationStatus: 'verified' }],
})

/** Home on `shown`, over a server with `listed`. */
function homeOn(shown: Project | null, listed: Project[]) {
  const history = new FakeHistory()
  const kept = new Map<string, string>()
  Object.assign(globalThis, {
    location: new URL('https://scan.example.org/'),
    window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} },
  })
  // Which places the last list allowed (src/shared/place-access.ts), for the time without a server.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } },
  })
  const server = { places: listed, answers: Promise.resolve() as Promise<void>, lists: 0, away: false, signedOut: false }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'https://scan.example.org')
    if (server.away) throw new TypeError('Failed to fetch')
    if (pathname === '/projects' && (init?.method ?? 'GET') === 'GET') {
      server.lists += 1
      if (server.signedOut) return new Response('{}', { status: 401 })
      const now = [...server.places]
      await server.answers
      return Response.json(now)
    }
    const world = /^\/projects\/([^/]+)\/world$/.exec(pathname)?.[1]
    return world && server.places.some((one) => one.projectId === world) ? Response.json(worldOf(world)) : new Response('{}', { status: 404 })
  }) as typeof fetch
  const doc = new FakeDocument()
  let selected = shown
  let state: HomeState | null = null
  const screen: HomeScreen = createHomeScreen({
    doc: asDocument(doc),
    home: { update: (next: HomeState) => { state = next }, drawFloors: () => {}, notice: () => {} } as unknown as Home,
    selected: () => selected, select: (next) => { selected = next },
    noServer: () => false, server: () => ({ online: true, addressCanChange: true, address: 'https://scan.example.org' }),
    checkServer: async () => 'no-answer', live: () => true, rebuilds: async () => 'unknown', serverName: () => 'scan',
    waiting: async () => [], patch: async () => null, putPlace: async () => null, remove: async () => null, openEditor: () => {},
    headset: async () => false,
    sendNewPlace: async (body) => {
      const made = { ...place('made', (JSON.parse(body) as { name: string }).name), areas: [] } as Project
      server.places = [made, ...server.places]
      return Response.json(made, { status: 201 })
    },
  })
  const sheet = (): FakeElement | null => doc.body.querySelector('.fp-places-sheet')
  const words = (selector: string): string[] => (sheet()?.querySelectorAll(selector) ?? []).map((one) => one.textContent.trim())
  return {
    doc, screen, server, sheet,
    cards: () => sheet()?.querySelectorAll('.fp-place') ?? [],
    names: () => words('.fp-place-name'),
    metas: () => words('.fp-place-meta'),
    selected: () => selected?.name ?? null,
    shown: () => state!.placeName,
    problem: () => state!.problem?.kind ?? null,
  }
}

const HOME = place('home', 'Home')
const WORKSHOP = place('workshop', 'Workshop')
const CABIN = place('cabin', 'Cabin')

test('a place deleted on the server goes from Your places as it opens, and one made there is listed with what it holds', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  await settle()
  phone.server.places = [HOME, CABIN]
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  assert.deepEqual(phone.names(), ['Home', 'Cabin'])
  assert.deepEqual(phone.metas(), ['1 room. 2 things.', '1 room. 2 things.'])
  assert.equal(phone.selected(), 'Home', 'the place Home shows stays')
})

test('the place Home shows was deleted: it goes, and Your places stays open on the ones that are left', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP, CABIN])
  await phone.screen.refresh()
  phone.server.places = [WORKSHOP, CABIN]
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  assert.deepEqual(phone.names(), ['Workshop', 'Cabin'])
  assert.equal(phone.selected(), null)
  assert.notEqual(phone.shown(), 'Home')
  phone.cards()[1]!.click()
  await settle()
  assert.equal(phone.selected(), 'Cabin', 'and one of them can be opened')

  const last = homeOn(HOME, [HOME])
  await last.screen.refresh()
  last.server.places = []
  last.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  assert.equal(last.sheet() === null, false, 'with none left the sheet stays, on the Home a first save makes')
  assert.deepEqual(last.metas(), ['No rooms yet'])
})

test('a place made while the list is on its way is kept', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  let answer = (): void => {}
  phone.server.answers = new Promise((resolve) => { answer = resolve })
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  phone.server.answers = Promise.resolve()
  phone.doc.getElementById('places-new')!.click()
  const name = phone.doc.body.querySelector('.fp-new-place')!.querySelector('input')!
  name.value = 'Corner shop'
  phone.doc.getElementById('new-place-save')!.click()
  await settle()
  assert.equal(phone.selected(), 'Corner shop')
  // The list asked for before the place was made: it doesn't have it.
  answer()
  await settle()
  assert.equal(phone.selected(), 'Corner shop')
  assert.equal(phone.shown(), 'Corner shop')
})

test('a server that doesn\'t answer leaves the list this phone has, and one that has nothing new leaves the cards alone', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  phone.screen.setStore({
    listPendingFrames: async () => [], getProject: async () => null, updateProject: async () => {}, listProjects: async () => [HOME, WORKSHOP],
    getThingsCopy: async () => null,
  } as unknown as Parameters<HomeScreen['setStore']>[0])
  await phone.screen.refresh()
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  const cards = phone.cards()
  const asked = phone.server.lists
  await phone.screen.refresh()
  await settle()
  assert.equal(phone.server.lists, asked + 1)
  // A card made again under a finger, or with the focus on it, would lose the tap or the focus.
  assert.ok(phone.cards().every((card, i) => card === cards[i]), 'the cards are the ones that were there')
  phone.server.away = true
  await phone.screen.refresh()
  await settle()
  assert.deepEqual(phone.names(), ['Home', 'Workshop'])
  assert.equal(phone.selected(), 'Home')
})

test('Change on Finish and Saves to on Tripod, Video and Photos open the same sheet, and it reads the places again too', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  phone.server.places = [HOME, CABIN]
  const picked = phone.screen.pickPlace(HOME)
  await settle()
  assert.deepEqual(phone.names(), ['Home', 'Cabin'])
  phone.cards()[1]!.click()
  assert.equal((await picked)?.name, 'Cabin')
  assert.equal(phone.selected(), 'Home', 'Home stays on the place it shows')
})

test('a sign-in that ended closes Your places, so Home can say so', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  phone.server.signedOut = true
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  phone.sheet()?.dispatchEvent(new FakeEvent('animationend'))
  assert.equal(phone.sheet() === null, true)
  assert.equal(phone.problem(), 'sign-in')
})

test('signing out still closes Your places', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  phone.screen.openSwitcher({ onChosen: () => {} })
  await settle()
  phone.screen.forgetAccount()
  phone.sheet()?.dispatchEvent(new FakeEvent('animationend'))
  assert.equal(phone.sheet() === null, true)
  assert.equal(phone.selected(), null)
})

test('the Places page stays open with the latest list if another device removed the current place', async () => {
  const phone = homeOn(HOME, [HOME, WORKSHOP])
  await phone.screen.refresh()
  phone.server.places = [CABIN, WORKSHOP]
  phone.screen.openSwitcher()
  await settle()
  const page = phone.doc.body.querySelector('.fp-places-page')
  assert.ok(page)
  assert.deepEqual(page.querySelectorAll('.fp-place-name').map((row) => row.textContent.trim()), ['Cabin', 'Workshop'])
  assert.equal(phone.selected(), null)
  phone.screen.forgetAccount()
  await settle()
  assert.equal(phone.doc.body.querySelector('.fp-places-page'), null)
})
