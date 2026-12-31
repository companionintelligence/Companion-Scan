/**
 * Every control of the editor's side panels can be brought under the pointer by scrolling and takes a click: the left
 * panel's in each of its tabs, the right panel's on each of its pages. Both are checked with the wheel and with Tab. The
 * left panel used to clip what did not fit, so on a laptop most of Things and the list of places were out of reach, and
 * Tab pushed the panel up under the top bar for good.
 *
 * The panels are flex columns that scroll, and their `.ed-fold` sections clip their own overflow. A flex item that
 * clips may be shrunk to nothing, so the panel shrank the sections instead of scrolling: the Save and Confirm buttons of
 * "Place location and heading", most Scene layers switches and the floor plan's button were out of reach of the wheel.
 *
 * The scrolling is real wheel events on a desktop and real touch scrolls on a phone, never scrollIntoView: that scrolls
 * a clipping box from a script, which a person cannot do, so a plain locator.click() passed while the fault was there.
 *
 * The world API is mocked with page.route, so no Scan server is needed and nothing is written anywhere.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-panel-reach
 */
import { test, expect, type Page } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'
import { openEditorTab, type LeftList } from './support/editor-page'
import { SCREENS, type ScreenName } from './support/editor-controls'
import { openSampleHome, sampleHome, WINDOWS } from './support/sample-home'
import { moveFingers } from './support/touch'

// page.route cannot see a request the editor's service worker makes.
test.use({ serviceWorkers: 'block' })

// The fixture owns its whole Place. An unrelated upload or delete from another
// worker would reload the editor halfway through the wheel and Tab checks.
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/events', () => {})
})

const SLUG = 'panel-reach-fixture'
/** An opaque colour as the browser writes it: rgb(r, g, b), or color(srgb r g b) for a color-mix(). One with an alpha has a slash or a fourth number. */
const OPAQUE = /^(rgb\(\d+, \d+, \d+\)|color\(srgb [\d.]+ [\d.]+ [\d.]+\))$/
const NOW = '2026-11-20T10:00:00.000Z'
const NO_GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function layer(type: string) {
  return { id: `layer-${type}`, type, label: type, visibleByDefault: true, encodedInGlb: true, source: 'glb', count: 1200 }
}

function scan(id: string, name: string) {
  return {
    scanId: id,
    projectId: null,
    sessionId: `sess-${id}`,
    filename: `${id}.glb`,
    name,
    glbUrl: `/scans/${id}.glb`,
    metadataUrl: `/scans/${id}.json`,
    geoPose: NO_GEO,
    localToWorld: IDENTITY,
    accuracyM: null,
    status: 'raw',
    capturedAt: NOW,
    detectionCount: 0,
    layerIndex: ['points', 'mesh', 'floor', 'detections', 'labels', 'cameraPath', 'cameraFrustums', 'rgbFrames', 'anchor'].map(layer),
  }
}

const THINGS = Array.from({ length: 14 }, (_, n) => ({
  thingId: `thing-${n}`, label: `thing ${n + 1}`, canonicalLabel: `thing ${n + 1}`, observations: [`obs-${n}`],
  firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', createdAt: NOW, updatedAt: NOW,
}))

const WORLD = {
  worldId: 'world-panel-reach',
  name: 'Panel reach fixture',
  shareSlug: SLUG,
  projectId: null,
  originGeoPose: NO_GEO,
  localFrame: { type: 'ENU_Y_UP', origin: NO_GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
  scans: [scan('scan-a', 'Room A'), scan('scan-b', 'Room B')],
  // More than a laptop's window has room for.
  things: THINGS,
  thingObservations: THINGS.map((thing, n) => ({
    observationId: `obs-${n}`, thingId: thing.thingId, scanId: 'scan-a', sessionId: 'sess-scan-a', targetId: `scan-a/${n}`,
    label: thing.label, canonicalLabel: thing.label, confidence: 0.8, worldPos: { x: n, y: 0.5, z: -1 }, observedAt: null, origin: 'matcher',
  })),
  members: [],
  comments: [],
  editPatches: [],
  jobs: [],
  createdAt: NOW,
  updatedAt: NOW,
}

/** The open place and more than a short window can list. */
const PLACES = ['Panel reach fixture', ...Array.from({ length: 12 }, (_, n) => `Place ${n + 1}`)].map((name, n) => ({
  projectId: n === 0 ? 'proj-default' : `proj-${n}`, name, lat: null, lng: null, address: null, capturedAt: NOW, scanCount: 1,
}))

async function mockApi(page: Page): Promise<void> {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/worlds/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/share')) return route.fulfill(json({ worldId: WORLD.worldId, shareSlug: SLUG, links: {} }))
    if (path.endsWith('/jobs')) return route.fulfill(json([]))
    return route.fulfill(json(WORLD))
  })
  // No scan has geometry or artifacts: the panels are what is under test.
  await page.route('**/scans/**', (route) => route.fulfill(json({ error: 'Artifact not found' }, 404)))
  await page.route('**/sessions/**', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
  await page.route('**/health', (route) => route.fulfill(json({ status: 'ok' })))
  await page.route('**/projects', (route) => route.fulfill(json([])))
  await page.route('**/project-locations', (route) => route.fulfill(json(PLACES)))
  // Signed out, so the top bar has its Account menu.
  await page.route('**/authenticate/**', (route) => route.fulfill(json({ error: 'not signed in' }, 401)))
}

/** The left panel, in each of its tabs. Scans is there once a room is open, so it goes last. */
const LEFT_PANELS: ReadonlyArray<{ title: string, tab: LeftList }> = [
  { title: 'Rooms', tab: 'rooms' },
  { title: 'Things', tab: 'things' },
  { title: 'Photos', tab: 'photos' },
  { title: 'Notes', tab: 'notes' },
  { title: 'Scans', tab: 'scans' },
]
const LEFT = '#sidebar-body'

/** The right panel, on each of its pages, for what is picked in the sample home. */
const RIGHT_PAGES: readonly ScreenName[] = ['A thing', 'Moving a thing', 'A scan', 'Lining a scan up', 'A photo', 'Place settings']
const RIGHT = '#details-drawer'

const CONTROLS = 'button, a[href], input, select, textarea, summary'

/** Scrolls the way a person does, over `x`, `y`: a wheel on a desktop, a finger on a phone. */
type Scroll = (x: number, y: number, dy: number) => Promise<void>

function wheel(page: Page): Scroll {
  return async (x, y, dy) => {
    await page.mouse.move(x, y)
    await page.mouse.wheel(0, dy)
  }
}

/** The finger's own touches. Playwright's Chromium 1234 answers `Input.synthesizeScrollGesture` with a start and an end and no move. */
function finger(page: Page): Scroll {
  return (x, y, dy) => moveFingers(page, [{ x, y }], [{ x, y: y - dy }], { rest: 120 })
}

/** Where a control of `panel` is, and whether it is what the pointer would hit there. */
function measure(page: Page, root: string, index: number) {
  return page.evaluate(({ root, index, selector }) => {
    const panel = document.querySelector<HTMLElement>(root)!
    const control = [...panel.querySelectorAll<HTMLElement>(selector)][index]!
    const box = control.getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    const hit = document.elementFromPoint(x, y)
    const bounds = panel.getBoundingClientRect()
    return { x, y, hit: hit !== null && (hit === control || control.contains(hit)), panel: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height } }
  }, { root, index, selector: CONTROLS })
}

/** The panel's controls that are there to be used, named for the failure message. */
function listControls(page: Page, root: string) {
  return page.evaluate(({ root, selector }) => {
    const panel = document.querySelector<HTMLElement>(root)!
    for (const section of panel.querySelectorAll('details')) section.open = true
    return [...panel.querySelectorAll<HTMLElement>(selector)].flatMap((el, index) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      if (style.display === 'none' || style.visibility === 'hidden' || box.width === 0 || box.height === 0) return []
      const name = el.id || (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) || el.getAttribute('aria-label') || el.tagName.toLowerCase()
      const clickable = (el.tagName === 'BUTTON' || el.tagName === 'A') && !(el as HTMLButtonElement).disabled
      return [{ index, name, clickable }]
    })
  }, { root, selector: CONTROLS })
}

/** Waits until a control has stood still for three frames: a scroll goes on for a while after the wheel or the finger. */
async function stoodStill(page: Page, root: string, index: number): Promise<void> {
  await page.evaluate(async ({ root, index, selector }) => {
    const control = [...document.querySelector<HTMLElement>(root)!.querySelectorAll<HTMLElement>(selector)][index]!
    const until = performance.now() + 2_000
    let top = control.getBoundingClientRect().top
    for (let still = 0; still < 3 && performance.now() < until;) {
      await new Promise((done) => requestAnimationFrame(done))
      const now = control.getBoundingClientRect().top
      still = Math.abs(now - top) < 0.5 ? still + 1 : 0
      top = now
    }
  }, { root, index, selector: CONTROLS })
}

/** Scroll until the control is under the pointer, or the panel has stopped moving. */
async function bringUnderPointer(page: Page, root: string, index: number, scroll: Scroll): Promise<{ x: number; y: number } | null> {
  let previous = Number.NaN
  let stuck = 0
  for (let attempt = 0; attempt < 30; attempt++) {
    const at = await measure(page, root, index)
    if (at.hit) {
      await stoodStill(page, root, index)
      const settled = await measure(page, root, index)
      if (settled.hit && Math.abs(settled.y - at.y) < 1) return { x: settled.x, y: settled.y }
      continue
    }
    stuck = Math.abs(at.y - previous) < 1 ? stuck + 1 : 0
    if (stuck > 2) return null
    previous = at.y
    const middle = at.panel.top + at.panel.height / 2
    const step = Math.max(-at.panel.height / 2, Math.min(at.panel.height / 2, at.y - middle))
    // Over the panel's left margin, where nothing inside it scrolls on its own, and clear of the edge that is dragged.
    await scroll(at.panel.left + 10, middle, step)
    await page.waitForTimeout(60)
    await stoodStill(page, root, index)
  }
  return null
}

/** Record where the next click lands and stop it there, so checking a button does not run it. */
async function armClickProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = window as unknown as { __probe?: { target: EventTarget | null } }
    if (probe.__probe) { probe.__probe.target = null; return }
    probe.__probe = { target: null }
    window.addEventListener('click', (event) => {
      if (!probe.__probe) return
      probe.__probe.target = event.target
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
  })
}

async function clickReached(page: Page, root: string, index: number): Promise<boolean> {
  return page.evaluate(({ root, index, selector }) => {
    const control = [...document.querySelector<HTMLElement>(root)!.querySelectorAll<HTMLElement>(selector)][index]!
    const probe = window as unknown as { __probe: { target: Node | null } }
    return probe.__probe.target !== null && control.contains(probe.__probe.target)
  }, { root, index, selector: CONTROLS })
}

async function openEditor(page: Page): Promise<void> {
  await mockApi(page)
  await page.goto(`/viewer.html?world=${SLUG}`)
  await expect(page.locator('.scan-item')).toHaveCount(2, { timeout: 30_000 })
  await expect(page.locator('.scan-status').first()).toContainText(/No geometry yet/, { timeout: 30_000 })
}

/** What of a panel the wheel or a finger cannot bring under the pointer, or a click does not land on. */
async function unreachable(page: Page, title: string, root: string, scroll: Scroll, phone = false): Promise<string[]> {
  await page.waitForTimeout(400) // a sheet's slide
  const missed: string[] = []
  for (const control of await listControls(page, root)) {
    const at = await bringUnderPointer(page, root, control.index, scroll)
    if (!at) { missed.push(`${title}: ${control.name} (not under the pointer)`); continue }
    if (!control.clickable) continue
    await armClickProbe(page)
    if (phone) await page.touchscreen.tap(at.x, at.y)
    else await page.mouse.click(at.x, at.y)
    if (!(await clickReached(page, root, control.index))) missed.push(`${title}: ${control.name} (the click went elsewhere)`)
    await page.evaluate(() => { delete (window as unknown as { __probe?: unknown }).__probe })
  }
  return missed
}

async function unreachableOnTheLeft(page: Page, scroll: Scroll, phone = false): Promise<string[]> {
  const missed: string[] = []
  for (const { title, tab } of LEFT_PANELS) {
    await openEditorTab(page, tab)
    missed.push(...await unreachable(page, title, LEFT, scroll, phone))
  }
  return missed
}

/** Presses Tab from `from` through a panel: how many of its controls held the focus and which of them could not be seen. */
async function tabThrough(page: Page, root: string, from: string): Promise<{ stops: number; hidden: string[] }> {
  await page.evaluate((panel) => { for (const section of document.querySelectorAll<HTMLDetailsElement>(`${panel} details`)) section.open = true }, root)
  await page.locator(from).last().focus()
  const hidden: string[] = []
  let stops = 0
  for (let press = 0; press < 200; press++) {
    await page.keyboard.press('Tab')
    const at = await page.evaluate((panel) => {
      const held = document.activeElement as HTMLElement | null
      if (!held?.closest(panel)) return null
      const box = held.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      const seen = hit !== null && (hit === held || held.contains(hit))
      return { name: held.id || held.getAttribute('aria-label') || (held.textContent ?? '').trim().slice(0, 40), seen }
    }, root)
    if (!at) break
    stops += 1
    if (!at.seen) hidden.push(at.name)
  }
  return { stops, hidden }
}

const topOf = (page: Page, selector: string): Promise<number> => page.locator(selector).evaluate((element) => element.getBoundingClientRect().top)

test.describe('editor side panels', () => {
  for (const size of WINDOWS) {
    const window = `${size.width}x${size.height}`
    test(`the wheel reaches every control of the left panel at ${window}`, async ({ page }) => {
      test.setTimeout(180_000)
      await page.setViewportSize(size)
      await openEditor(page)
      expect(await unreachableOnTheLeft(page, wheel(page))).toEqual([])
    })

    test(`Tab brings every control of the left panel into view and the panel stays put, at ${window}`, async ({ page }) => {
      test.setTimeout(180_000)
      await page.setViewportSize(size)
      await openEditor(page)
      const top = await topOf(page, '#home-plan')
      const each = async (how: string): Promise<void> => {
        for (const { tab, title } of LEFT_PANELS) {
          await openEditorTab(page, tab)
          const { stops, hidden } = await tabThrough(page, LEFT, '#sidebar-tabs .ed-tab:visible')
          expect(hidden, `${title}, ${how}`).toEqual([])
          expect(await topOf(page, '#home-plan'), `${title}, ${how}: the panel's head has not moved`).toBe(top)
          if (tab === 'things') expect(stops, 'every thing has its row').toBeGreaterThanOrEqual(THINGS.length)
        }
      }
      await each('open')
      await page.locator('#btn-panel').click()
      await page.locator('#home-rail [data-rail="rooms"]').click()
      await expect(page.locator('#sidebar')).toHaveClass(/is-over/)
      await each('over the view')
    })

    for (const name of RIGHT_PAGES) {
      test(`the right panel, ${name}: the wheel and Tab reach every control at ${window}`, async ({ page }) => {
        test.setTimeout(180_000)
        await page.setViewportSize(size)
        await sampleHome(page, { photos: name === 'A photo' })
        await openSampleHome(page)
        await SCREENS[name](page)
        const top = await topOf(page, '#picked-title')
        expect(await unreachable(page, name, RIGHT, wheel(page))).toEqual([])
        expect((await tabThrough(page, RIGHT, '#details-collapse-btn')).hidden).toEqual([])
        expect(await topOf(page, '#picked-title'), "the panel's head has not moved").toBe(top)
      })
    }
  }

  test('the place\'s name opens the list of places, and the wheel reaches the last one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    await openEditor(page)
    await page.locator('#toolbar-project').click()
    await expect(page.locator('#place-menu [data-place]')).toHaveCount(PLACES.length)
    expect(await unreachable(page, 'The places', '#place-menu > .ed-menu', wheel(page))).toEqual([])
    expect((await tabThrough(page, '#place-menu > .ed-menu', '#toolbar-project')).hidden).toEqual([])
    await page.locator('#place-menu-settings').click()
    await expect(page.locator('#place-menu')).toHaveJSProperty('open', false)
    await expect(page.locator('#picked-place')).toBeVisible()
  })

  test('a panel closed on a computer is still closed after a reload, and the rail opens the list that is asked for', async ({ page }) => {
    await page.setViewportSize({ width: 1536, height: 649 })
    await openEditor(page)
    await page.locator('#btn-panel').click()
    await page.reload()
    await expect(page.locator('.scan-item')).toHaveCount(2, { timeout: 30_000 })
    await expect(page.locator('#sidebar')).toBeHidden()
    await page.locator('#home-rail button', { hasText: 'Things' }).click()
    await expect(page.locator('#tab-things')).toBeVisible()
    await expect(page.locator('#btn-panel')).toHaveText('Keep open')
    await page.locator('#btn-panel').click()
    await page.reload()
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect(page.locator('#tab-things')).toBeVisible()
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('a finger reaches every control of the left panel', async ({ page }) => {
      test.setTimeout(240_000)
      await openEditor(page)
      expect(await unreachableOnTheLeft(page, finger(page), true)).toEqual([])
    })

    for (const name of RIGHT_PAGES) {
      test(`the right panel, ${name}: a finger reaches every control`, async ({ page }) => {
        test.setTimeout(240_000)
        await sampleHome(page, { photos: name === 'A photo' })
        await openSampleHome(page)
        await SCREENS[name](page)
        expect(await unreachable(page, name, RIGHT, finger(page), true)).toEqual([])
      })
    }
  })
})

/** The top bar's menus. Show is beside the tools, where nothing clips it. */
const MENUS = ['place-menu', 'help-menu', 'account-menu']
/** These two are behind the ? button where the bar has no room for them. */
const BEHIND_MORE = ['help-menu', 'account-menu']

/** Opens a menu on a phone, as a person would. */
async function tapOpen(page: Page, id: string): Promise<void> {
  if (BEHIND_MORE.includes(id)) {
    await page.locator('#rest-menu > summary').tap()
    await page.locator(`[data-opens="${id}"]`).tap()
  } else await page.locator(`#${id} > summary`).tap()
  await expect(page.locator(`#${id}`)).toHaveJSProperty('open', true)
}

const tapClosed = (page: Page, id: string): Promise<void> => page.locator(BEHIND_MORE.includes(id) ? '#rest-menu > summary' : `#${id} > summary`).tap()

/** Whether a menu's panel is in the browser's top layer, and where it is on the page. */
const panelState = (page: Page, id: string) => page.locator(`#${id} > :not(summary)`).evaluate((panel) => {
  const box = panel.getBoundingClientRect()
  return { popover: panel.matches(':popover-open'), attribute: panel.getAttribute('popover'), x: box.x, y: box.y, right: box.right, bottom: box.bottom }
})

test.describe('the top bar\'s menus', () => {
  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    // iOS Safari clips a fixed panel to the top bar when it scrolls sideways, which on a phone it does, and Chrome does not:
    // there the menu opened and nothing showed. A panel drawn in the top layer cannot be clipped by the bar around it.
    test('each menu\'s panel is drawn in the top layer, on the screen, and let go of when it closes', async ({ page }) => {
      test.setTimeout(180_000)
      await openEditor(page)
      for (const id of [...MENUS, 'rest-menu']) {
        await tapOpen(page, id)
        await expect.poll(async () => (await panelState(page, id)).popover, `${id} is a popover`).toBe(true)
        const open = await panelState(page, id)
        expect(open.x, `${id} starts on the screen`).toBeGreaterThanOrEqual(0)
        expect(open.right, `${id} ends on the screen`).toBeLessThanOrEqual(390)
        expect(open.y, `${id} is under the bar, not over it`).toBeGreaterThanOrEqual(56)
        expect(open.bottom, `${id} fits the screen`).toBeLessThanOrEqual(844)
        await expect(page.locator(`#${id} > :not(summary)`)).toBeVisible()
        // Nothing of the 3D view shows through the panel: its colour is opaque.
        await expect(page.locator(`#${id} > :not(summary)`)).toHaveCSS('background-color', OPAQUE)
        await tapClosed(page, id)
        await expect(page.locator(`#${id}`)).toHaveJSProperty('open', false)
        if (BEHIND_MORE.includes(id)) await tapClosed(page, 'rest-menu')
        // The menu lets go of its panel on `toggle`, which comes after `open` has changed.
        await expect.poll(() => panelState(page, id), `${id} is an ordinary panel again`).toMatchObject({ popover: false, attribute: null })
      }
    })

    test('opening another menu closes the one that was open, and the popover with it', async ({ page }) => {
      test.setTimeout(180_000)
      await openEditor(page)
      await tapOpen(page, 'help-menu')
      await expect(page.locator('#rest-menu'), 'the ? menu closes as it opens Help').toHaveJSProperty('open', false)
      await expect.poll(async () => (await panelState(page, 'help-menu')).popover).toBe(true)
      await tapOpen(page, 'place-menu')
      await expect(page.locator('#help-menu')).toHaveJSProperty('open', false)
      await expect.poll(() => panelState(page, 'help-menu')).toMatchObject({ popover: false, attribute: null })
      await expect.poll(async () => (await panelState(page, 'place-menu')).popover).toBe(true)
    })

    // The first press outside an open menu only closes it, and never picks anything: an object's label is part of the 3D
    // view, so a press on it is like one on the empty view (wireMenuDismiss, src/viewer/editor-layout.ts). The chair's
    // label is put where no menu's panel covers it and no button sits, so that the press is on the 3D view.
    // Every menu with a finger, and every kind of pointer on the one menu that sits highest, which leaves the label most room.
    const PRESSES = [
      ...MENUS.map((id) => ({ pointer: 'touch' as const, id })),
      { pointer: 'mouse' as const, id: 'help-menu' },
      { pointer: 'pen' as const, id: 'help-menu' },
    ]
    for (const { pointer, id } of PRESSES) {
      test(`with ${id} open, the first ${pointer} press on an object's label only closes it`, async ({ page, context }) => {
        test.setTimeout(120_000)
        await mockTinyPlace(page, [{ id: 'room', name: 'Room', capturedAt: NOW }])
        // Signed out, so the top bar has its Account menu.
        await page.route('**/authenticate/whoami', (route) => route.fulfill({ status: 401, json: { error: 'not signed in' } }))
        await openTinyPlace(page, 1)
        await tinyPlaceLoaded(page)
        // The camera turned so that the chair's label is on the left of the 3D view, below every panel.
        await page.evaluate(() => {
          const hook = (window as unknown as { __editorTest: { lookFrom: (scan: string, from: number[], to: number[]) => unknown } }).__editorTest
          hook.lookFrom('room', [0.5, 1.2, 3], [1.2, 1, -0.5])
        })
        const chip = page.locator('.label3d', { hasText: 'chair' }).first()
        await expect(chip).toBeVisible()
        const frames = (count: number) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame) }, count)
        await frames(2)
        const box = (await chip.boundingBox())!
        // The right end of the label: clear of the buttons down the left side of the view.
        const at = { x: box.x + box.width - 10, y: box.y + box.height / 2 }
        const picked = () => page.locator('#picked-title').textContent()
        expect(await picked(), 'nothing is picked as the Place opens').toBe('')

        await tapOpen(page, id)
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, at), 'the label is on the 3D view, outside the panel').toBe('viewer-canvas')

        const cdp = await context.newCDPSession(page)
        const press = async (): Promise<void> => {
          if (pointer === 'mouse') return page.mouse.click(at.x, at.y)
          if (pointer === 'touch') return page.touchscreen.tap(at.x, at.y)
          const pen = { ...at, button: 'left', clickCount: 1, pointerType: 'pen' } as const
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pen })
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pen, buttons: 1 })
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pen, buttons: 0 })
        }

        await press()
        await expect(page.locator(`#${id}`), 'the press closes the menu').toHaveJSProperty('open', false)
        await frames(3)
        expect(await picked(), 'and picks nothing').toBe('')

        // With no menu open the press picks the object, as it always did.
        await press()
        await expect.poll(picked).toContain('Chair')
      })
    }
  })

  test('on a phone Show fits between the top bar and the tools and a press outside it only closes it', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
    const page = await context.newPage()
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#show-menu > summary').tap()
    const box = (await page.locator('#show-panel').boundingBox())!
    const bar = (await page.locator('#top-toolbar').boundingBox())!
    const tools = (await page.locator('#btn-plan').boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height)
    expect(box.y + box.height).toBeLessThanOrEqual(tools.y)
    expect(await unreachable(page, 'Show', '#show-panel', finger(page), true)).toEqual([])
    await page.touchscreen.tap(195, (bar.y + bar.height + box.y) / 2)
    await expect(page.locator('#show-menu')).toHaveJSProperty('open', false)
    await expect(page.locator('#home-here')).toBeHidden()
    await expect(page.locator('#picked-title')).toBeHidden()
    await context.close()
  })

  test('on a wide screen a panel stays under its button, and is not in the top layer', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await openEditor(page)
    for (const id of MENUS) {
      await page.locator(`#${id} > summary`).click()
      await expect(page.locator(`#${id} > :not(summary)`)).toBeVisible()
      await expect(page.locator(`#${id} > :not(summary)`)).toHaveCSS('background-color', OPAQUE)
      expect(await panelState(page, id), id).toMatchObject({ popover: false, attribute: null })
      await page.locator(`#${id} > summary`).click()
    }
  })
})
