/**
 * Every control of the editor's side panels can be brought under the pointer by scrolling, and takes a click.
 *
 * The panels are flex columns that scroll, and their `.layer-tool` sections clip their own overflow. A flex item that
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
import { test, expect, type CDPSession, type Page } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'

// page.route cannot see a request the editor's service worker makes.
test.use({ serviceWorkers: 'block' })

const SLUG = 'panel-reach-fixture'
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

const WORLD = {
  worldId: 'world-panel-reach',
  name: 'Panel reach fixture',
  shareSlug: SLUG,
  projectId: null,
  originGeoPose: NO_GEO,
  localFrame: { type: 'ENU_Y_UP', origin: NO_GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
  scans: [scan('scan-a', 'Room A'), scan('scan-b', 'Room B')],
  things: [],
  thingObservations: [],
  members: [],
  comments: [],
  editPatches: [],
  jobs: [],
  createdAt: NOW,
  updatedAt: NOW,
}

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
  await page.route('**/projects', (route) => route.fulfill(json([])))
  await page.route('**/project-locations', (route) => route.fulfill(json([])))
  await page.route('**/authenticate/**', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
}

interface Panel {
  title: string
  tab: 'world' | 'layers' | 'edit' | 'scans'
  root: string
  /** A panel of the right drawer whose tab keeps to the left sheet on a phone: it is opened with the "Details" button. */
  behindDetails?: boolean
}

const PANELS: Panel[] = [
  { title: 'Project', tab: 'world', root: '#tab-world' },
  { title: 'Layers', tab: 'layers', root: '#tab-layers' },
  // Empty on a phone, where these controls head the Layers panel.
  { title: 'Scene layers', tab: 'layers', root: '#sidebar-layer-info' },
  { title: 'Edit', tab: 'edit', root: '#tab-edit' },
  { title: 'Items', tab: 'scans', root: '#details-items', behindDetails: true },
]

const CONTROLS = 'button, a[href], input, select, textarea, summary'

/** Scrolls the way a person does, over `x`, `y`: a wheel on a desktop, a finger on a phone. */
type Scroll = (x: number, y: number, dy: number) => Promise<void>

function wheel(page: Page): Scroll {
  return async (x, y, dy) => {
    await page.mouse.move(x, y)
    await page.mouse.wheel(0, dy)
  }
}

function finger(cdp: CDPSession): Scroll {
  return async (x, y, dy) => {
    await cdp.send('Input.synthesizeScrollGesture', { x: Math.round(x), y: Math.round(y), yDistance: Math.round(-dy), gestureSourceType: 'touch', speed: 4000, preventFling: true })
  }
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

/** Scroll until the control is under the pointer, or the panel has stopped moving. */
async function bringUnderPointer(page: Page, root: string, index: number, scroll: Scroll): Promise<{ x: number; y: number } | null> {
  let previous = Number.NaN
  let stuck = 0
  for (let attempt = 0; attempt < 30; attempt++) {
    const at = await measure(page, root, index)
    if (at.hit) return { x: at.x, y: at.y }
    stuck = Math.abs(at.y - previous) < 1 ? stuck + 1 : 0
    if (stuck > 2) return null
    previous = at.y
    const middle = at.panel.top + at.panel.height / 2
    const step = Math.max(-at.panel.height / 2, Math.min(at.panel.height / 2, at.y - middle))
    // Over the panel's left margin, where nothing inside it scrolls on its own.
    await scroll(at.panel.left + 4, middle, step)
    await page.waitForTimeout(60)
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

/** Show a panel, with the phone's sheets opened and shut as a person would. */
async function showPanel(page: Page, panel: Panel, phone: boolean): Promise<void> {
  const collapsed = (id: string) => page.locator(id).evaluate((el) => el.classList.contains('collapsed'))
  if (phone) {
    if (!(await collapsed('#details-drawer'))) await page.locator('#details-collapse-btn').click()
    if (await collapsed('#sidebar')) await page.locator('#sidebar-reopen-tab').click()
  }
  // A scan is selected first, so the panels that describe one have their controls. On a phone the Scans and Things tabs
  // keep to the left sheet, and the other tabs' panels take its place in the right one.
  await page.locator('.sidebar-tab[data-tab="scans"]').click()
  await page.locator('.scan-item').first().click()
  await page.locator(`.sidebar-tab[data-tab="${panel.tab}"]`).click()
  if (phone && panel.behindDetails) {
    await page.locator('#sidebar-collapse-btn').click()
    await page.locator('#details-reopen-tab').click()
  }
  await page.waitForTimeout(400) // the drawers' width and slide transitions
}

async function unreachable(page: Page, scroll: Scroll, phone: boolean): Promise<string[]> {
  const missed: string[] = []
  for (const panel of PANELS) {
    await showPanel(page, panel, phone)
    for (const control of await listControls(page, panel.root)) {
      const at = await bringUnderPointer(page, panel.root, control.index, scroll)
      if (!at) { missed.push(`${panel.title}: ${control.name} (not under the pointer)`); continue }
      if (!control.clickable) continue
      await armClickProbe(page)
      if (phone) await page.touchscreen.tap(at.x, at.y)
      else await page.mouse.click(at.x, at.y)
      if (!(await clickReached(page, panel.root, control.index))) missed.push(`${panel.title}: ${control.name} (the click went elsewhere)`)
      await page.evaluate(() => { delete (window as unknown as { __probe?: unknown }).__probe })
    }
  }
  return missed
}

test.describe('editor side panels', () => {
  for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    test(`every control is reachable with the mouse wheel at ${size.width}x${size.height}`, async ({ page }) => {
      test.setTimeout(180_000)
      await page.setViewportSize(size)
      await openEditor(page)
      expect(await unreachable(page, wheel(page), false)).toEqual([])
    })
  }

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('every control is reachable with a finger', async ({ page, context }) => {
      test.setTimeout(240_000)
      await openEditor(page)
      // One sheet at a time, so the left rail's sections are at the head of their tabs' panels, not left behind.
      await expect(page.locator('#tab-layers #quality-section')).toHaveCount(1)
      await expect(page.locator('#tab-world #project-switcher')).toHaveCount(1)
      const cdp = await context.newCDPSession(page)
      expect(await unreachable(page, finger(cdp), true)).toEqual([])
    })
  })
})

const MENUS = ['view-menu', 'help-menu', 'workspace-menu', 'share-menu']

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
      for (const id of MENUS) {
        const summary = page.locator(`#${id} > summary`)
        await summary.tap()
        await expect(page.locator(`#${id}`)).toHaveJSProperty('open', true)
        const open = await panelState(page, id)
        expect(open.popover, `${id} is a popover`).toBe(true)
        expect(open.x, `${id} starts on the screen`).toBeGreaterThanOrEqual(0)
        expect(open.right, `${id} ends on the screen`).toBeLessThanOrEqual(390)
        expect(open.y, `${id} is under the bar, not over it`).toBeGreaterThanOrEqual(56)
        expect(open.bottom, `${id} fits the screen`).toBeLessThanOrEqual(844)
        await expect(page.locator(`#${id} > :not(summary)`)).toBeVisible()
        // Nothing of the 3D view shows through the panel: an opaque colour reads as rgb(), never as rgba().
        await expect(page.locator(`#${id} > :not(summary)`)).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/)
        await summary.tap()
        await expect(page.locator(`#${id}`)).toHaveJSProperty('open', false)
        expect(await panelState(page, id), `${id} is an ordinary panel again`).toMatchObject({ popover: false, attribute: null })
      }
    })

    test('opening another menu closes the one that was open, and the popover with it', async ({ page }) => {
      test.setTimeout(180_000)
      await openEditor(page)
      await page.locator('#help-menu > summary').tap()
      expect((await panelState(page, 'help-menu')).popover).toBe(true)
      await page.locator('#share-menu > summary').tap()
      await expect(page.locator('#help-menu')).toHaveJSProperty('open', false)
      expect(await panelState(page, 'help-menu')).toMatchObject({ popover: false, attribute: null })
      expect((await panelState(page, 'share-menu')).popover).toBe(true)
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
        const picked = () => page.locator('#inspector-title').textContent()
        expect(await picked(), 'the newest scan is picked as the Place opens').toBe('Room')

        await page.locator(`#${id} > summary`).tap()
        await expect(page.locator(`#${id}`)).toHaveJSProperty('open', true)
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
        expect(await picked(), 'and picks nothing').toBe('Room')

        // With no menu open the press picks the object, as it always did.
        await press()
        await expect.poll(picked).toContain('chair')
      })
    }
  })

  test('on a wide screen a panel stays under its button, and is not in the top layer', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await openEditor(page)
    for (const id of MENUS) {
      await page.locator(`#${id} > summary`).click()
      await expect(page.locator(`#${id} > :not(summary)`)).toBeVisible()
      await expect(page.locator(`#${id} > :not(summary)`)).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/)
      expect(await panelState(page, id), id).toMatchObject({ popover: false, attribute: null })
      await page.locator(`#${id} > summary`).click()
    }
  })
})
