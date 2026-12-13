/**
 * The two map dialogs of the editor, opened on a mocked Place, and the size of every piece of text in them.
 *
 *  - Place on map for a scan (src/viewer/geo-placement-map.ts): the scan row's own button.
 *  - Place on map for the Place itself (src/viewer/place-georef-map.ts): the Place location panel's button, with its
 *    legend of scans and its History open.
 *
 * Both draw a Leaflet map with the Scan server's basemap question on it. The server's setting here names a host that is
 * not this app's own and that nobody answers for: the person is asked, nothing is fetched, and every request that leaves
 * localhost is refused, so a spec that runs this opens no connection to anything.
 *
 * The text floor these hold the dialogs to is the editor's (public/styles/app.css, `--ci-text-min`): the sizes the rules
 * give with a mouse stay, and on a touch screen, where `(pointer: coarse)` matches, no text is under 14px. A field is 16px
 * there, the page's own floor for fields (tests/unit/node/viewport_zoom.test.ts). Two specs run it: the Chromium mock one,
 * with and without touch emulation, and the one the WebKit projects (the iPhone 15 profile among them) match.
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { composeYUpTransform } from '../../src/world/geo'
import type { GeoPose, Project, ProjectGeoreference, ScanManifest } from '../../src/world/types'
import { TINY_SLUG, mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './tiny-place'

const PROJECT_ID = 'proj-map-dialogs'
const PLACE_NAME = 'Map dialog place'
const NO_FIX: GeoPose = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const FOLLOWS_ID = 'scan-follows'
const STAYS_ID = 'scan-stays'

const GEOREFERENCE: ProjectGeoreference = {
  origin: { lat: 51.500123, lng: -0.119876, altitudeM: null, accuracyM: 8 },
  heightDatum: 'unknown',
  bearingDeg: 41.5,
  bearingAccuracyDeg: 5,
  convention: 2,
  datum: 'WGS84',
  source: 'typed',
  registeredAt: '2026-11-17T10:00:00.000Z',
  anchorRef: null,
}

const EARLIER: ProjectGeoreference = { ...GEOREFERENCE, origin: { ...GEOREFERENCE.origin, lat: 51.5 }, registeredAt: '2026-11-10T10:00:00.000Z' }

/** The Place with its location, as the server holds it: two saves, the first replaced by the second. */
const PLACE: Project = { projectId: PROJECT_ID, name: PLACE_NAME, createdAt: 0, updatedAt: 0, floors: [], georeference: GEOREFERENCE, georefVersion: 2 }

function scan(scanId: string, name: string, extra: Partial<ScanManifest>): ScanManifest {
  return {
    scanId,
    projectId: PROJECT_ID,
    sessionId: null,
    filename: `${scanId}.glb`,
    name,
    glbUrl: `/scans/${scanId}.glb`,
    geoPose: NO_FIX,
    localToWorld: composeYUpTransform({ x: scanId === FOLLOWS_ID ? 0 : 6, y: 0, z: 0 }, 15, 1),
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: '2026-11-01T10:00:00.000Z',
    pointCount: null,
    detectionCount: 1,
    layerIndex: [],
    status: 'ready',
    ...extra,
  }
}

const SCANS: ScanManifest[] = [
  // Placed by the Place's location: it turns with the Place.
  scan(FOLLOWS_ID, 'Kitchen', { calibrationStatus: 'verified', placementSource: 'georeference', placementUncertaintyM: 8 }),
  // Placed by its own fix: it stays where it is.
  scan(STAYS_ID, 'Garden', { geoPose: { lat: 51.5002, lng: -0.1199, altitudeM: null, bearing: 90, accuracyM: 12 }, accuracyM: 12, placementSource: 'gps-compass', placementUncertaintyM: 12 }),
]

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** What `GET /worlds/:slug/scans/:id/geo-pose` answers for a scan of a Place that has a location. */
function geoPoseReply(scanId: string): Record<string, unknown> {
  const row = SCANS.find((entry) => entry.scanId === scanId)!
  return {
    scanId,
    filename: row.filename,
    name: row.name,
    revision: 0,
    frame: { origin: { lat: GEOREFERENCE.origin.lat, lng: GEOREFERENCE.origin.lng }, originHeight: null, registered: true, georefVersion: 2 },
    frameProblem: null,
    pose: null,
    poseProblem: null,
    anchor: null,
    anchorHeld: null,
    placement: row.localToWorld,
    calibratedPlacement: null,
    maxRadiusM: 250,
  }
}

/**
 * Mocks the Place, its scans, its location and history, and the Scan server's basemap setting, and opens the editor on it.
 * Nothing leaves localhost: whatever does is refused, and the basemap's own question stays unanswered.
 */
export async function openMapDialogsEditor(page: Page): Promise<void> {
  // The route registered last answers first: the refusal goes first, then the tiny Place, then what this adds to it.
  await page.route((url) => !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), (route) => route.abort())
  await mockTinyPlace(page, [
    { id: FOLLOWS_ID, name: 'Kitchen', capturedAt: '2026-11-01T10:00:00.000Z' },
    { id: STAYS_ID, name: 'Garden', capturedAt: '2026-11-02T10:00:00.000Z' },
  ])
  await page.route(/\/capabilities(\?.*)?$/, (route) => json(route, {
    basemap: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: [{ text: 'Example Maps', href: 'https://tiles.example.test/copyright' }], maxZoom: 19 },
  }))
  await page.route(/\/projects(\?.*)?$/, (route) => json(route, [PLACE]))
  await page.route(new RegExp(`/projects/${PROJECT_ID}(\\?.*)?$`), (route) => json(route, PLACE))
  await page.route(new RegExp(`/projects/${PROJECT_ID}/georeference-seed(\\?.*)?$`), (route) => json(route, { error: 'no estimate' }, 404))
  await page.route(new RegExp(`/projects/${PROJECT_ID}/georeference/history(\\?.*)?$`), (route) => json(route, {
    projectId: PROJECT_ID,
    georefVersion: 2,
    georeference: GEOREFERENCE,
    history: [{ georeference: EARLIER, georefVersion: 1, supersededAt: '2026-11-17T10:00:00.000Z', reason: 'replaced' }],
  }))
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/scans/[^/]+/geo-pose(\\?.*)?$`), (route) => {
    const scanId = /\/scans\/([^/]+)\/geo-pose/.exec(route.request().url())![1]!
    return json(route, geoPoseReply(scanId))
  })
  await page.route(new RegExp(`/worlds/${TINY_SLUG}(\\?.*)?$`), (route) => json(route, {
    worldId: 'world-tiny',
    name: PLACE_NAME,
    shareSlug: TINY_SLUG,
    projectId: PROJECT_ID,
    originGeoPose: NO_FIX,
    localFrame: { type: 'ENU_Y_UP', origin: NO_FIX, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    georeference: GEOREFERENCE,
    georefVersion: 2,
    scans: SCANS,
    things: [],
    thingObservations: [],
    members: [],
    comments: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
  }))
  await openTinyPlace(page, SCANS.length)
  await tinyPlaceLoaded(page)
}

/** The Place on map dialog for the scan on the first row: its button on the selected row, the map and its question drawn. */
export async function openScanDialog(page: Page): Promise<void> {
  await revealSidebar(page)
  await page.locator('.scan-item', { hasText: 'Kitchen' }).first().click()
  await page.locator('.scan-item.active [data-scan-action="place"]').click()
  const dialog = page.locator('.geo-placement:not(.place-georef)')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.geo-placement-status')).toHaveText('Not anchored on the map yet: place it and save.', { timeout: 30_000 })
  await expect(dialog.locator('.cs-basemap-status')).toContainText('tiles.example.test', { timeout: 30_000 })
}

/** The Place on map dialog for the Place: from the Place location panel, with its legend and its History open. */
export async function openPlaceDialog(page: Page): Promise<void> {
  await revealSidebar(page)
  await page.click('.sidebar-tab[data-tab="world"]')
  await page.locator('#georeference-section > summary').click()
  const open = page.locator('#georef-place-on-map')
  await expect(open).toBeEnabled({ timeout: 30_000 })
  await open.click()
  const dialog = page.locator('.place-georef')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.place-georef-legend li')).toHaveCount(2, { timeout: 30_000 })
  await dialog.locator('details > summary').click()
  await expect(dialog.locator('.georef-history-row')).toHaveCount(1, { timeout: 30_000 })
  await expect(dialog.locator('.cs-basemap-status')).toContainText('tiles.example.test', { timeout: 30_000 })
}

/** A phone shows one sheet at a time: the details drawer is shut and the sidebar brought back before a tab is tapped. */
async function revealSidebar(page: Page): Promise<void> {
  const collapsed = (selector: string) => page.locator(selector).evaluate((el) => el.classList.contains('collapsed'))
  if ((await page.locator('#details-drawer').count()) > 0 && !(await collapsed('#details-drawer')) && (await page.viewportSize())!.width <= 720) await page.click('#details-collapse-btn')
  if (await collapsed('#sidebar')) await page.click('#sidebar-reopen-tab')
}

export interface TextSize {
  /** The element: its tag, with its classes or its name. */
  element: string
  text: string
  px: number
}

/**
 * Every visible piece of text in `root`, and every field, with the size it is drawn at. The compass rose is left out: it is
 * a 64px drawing whose letters are SVG text, labelling the points of a compass, and the stylesheet does not size them.
 */
export async function textSizes(page: Page, root: string): Promise<TextSize[]> {
  return page.locator(root).evaluate((dialog) => {
    const rows: Array<{ element: string; text: string; px: number }> = []
    const name = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}${el.getAttribute('name') ? `[name=${el.getAttribute('name')}]` : ''}`
    for (const el of [dialog, ...dialog.querySelectorAll('*')]) {
      if (el.closest('svg') || !(el instanceof HTMLElement)) continue
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || el.getClientRects().length === 0) continue
      const field = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement
      const own = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('').trim()
      if (!field && own === '') continue
      rows.push({ element: name(el), text: field ? `(${el.getAttribute('name')})` : own.slice(0, 40), px: parseFloat(style.fontSize) })
    }
    return rows
  })
}

/** The size of the first visible element `selector` matches in `root`. */
export async function sizeOf(page: Page, root: string, selector: string): Promise<number> {
  const target = page.locator(root).locator(selector).first()
  await expect(target, `${selector} is in ${root}`).toBeVisible()
  return target.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
}

/** What a selector comes to with a mouse, and on a touch screen. */
export interface SizeRule {
  root: string
  selector: string
  mouse: number
  touch: number
}

const SCAN = '.geo-placement:not(.place-georef)'
const PLACE_ROOT = '.place-georef'

/**
 * The sizes the dialogs' text has: with a mouse the ones the stylesheet gave it before the floor reached these dialogs (12px for
 * the form's words, 13px for the card and its buttons, 11px for the basemap's question, which the floor leaves as it was),
 * and on a touch screen 14px, 16px for a field.
 */
export const SIZE_RULES: readonly SizeRule[] = [
  { root: SCAN, selector: '.geo-placement-head h2', mouse: 15, touch: 15 },
  { root: SCAN, selector: '.geo-placement-head button', mouse: 13, touch: 14 },
  { root: SCAN, selector: '.geo-placement-note', mouse: 12, touch: 14 },
  { root: SCAN, selector: '.geo-placement-form label', mouse: 12, touch: 14 },
  { root: SCAN, selector: '.geo-placement-form input[name="lat"]', mouse: 12, touch: 16 },
  { root: SCAN, selector: '.geo-placement-form select[name="source"]', mouse: 12, touch: 16 },
  { root: SCAN, selector: '.geo-placement-row button[data-turn]', mouse: 13, touch: 14 },
  { root: SCAN, selector: '.geo-placement-status', mouse: 12, touch: 14 },
  { root: SCAN, selector: 'button.geo-placement-save', mouse: 13, touch: 14 },
  { root: SCAN, selector: '.geo-basemap-title', mouse: 11, touch: 14 },
  { root: SCAN, selector: '.geo-basemap-btn', mouse: 11, touch: 14 },
  { root: SCAN, selector: '.leaflet-control-scale-line', mouse: 12, touch: 14 },
  { root: SCAN, selector: '.leaflet-control-attribution', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.geo-placement-head h2', mouse: 15, touch: 15 },
  { root: PLACE_ROOT, selector: '.geo-placement-head button', mouse: 13, touch: 14 },
  { root: PLACE_ROOT, selector: '.geo-placement-note[data-role="hint"]', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.geo-placement-form label', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.place-georef-legend li > span:last-child', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.geo-placement-status', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: 'button[data-action="save"]', mouse: 13, touch: 14 },
  { root: PLACE_ROOT, selector: 'details > summary', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.georef-history-row', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.georef-history-title', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.georef-history-row button', mouse: 12, touch: 14 },
  { root: PLACE_ROOT, selector: '.geo-basemap-title', mouse: 11, touch: 14 },
]

/**
 * Registers the specs of both dialogs for a project: `touch(projectName)` says whether that project's browser is a touch
 * screen. Each one is also held to what the browser itself says, `(pointer: coarse)`, so a profile that stops being a touch
 * screen fails here rather than passing at the desktop sizes.
 */
export function registerMapDialogTextSpecs(touch: (projectName: string) => boolean): void {
  const checkDialog = async (page: Page, root: string, projectName: string): Promise<void> => {
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
    expect(coarse, `${projectName} is ${touch(projectName) ? 'a touch screen' : 'a mouse'}: (pointer: coarse) is ${coarse}`).toBe(touch(projectName))
    const sizes = await textSizes(page, root)
    expect(sizes.length, 'the dialog\'s text was read').toBeGreaterThan(15)
    if (coarse) {
      // Nothing under 14px, and a field at 16px.
      const under = sizes
        .filter((row) => row.px < (row.element.startsWith('input') || row.element.startsWith('select') ? 16 : 14))
        .map((row) => `${row.px}px ${row.element} "${row.text}"`)
      expect(under, 'text under the touch floor').toEqual([])
    }
    for (const rule of SIZE_RULES.filter((entry) => entry.root === root)) {
      expect(await sizeOf(page, root, rule.selector), `${rule.selector} ${coarse ? 'on a touch screen' : 'with a mouse'}`).toBe(coarse ? rule.touch : rule.mouse)
    }
  }

  test('the Place on map dialog for a scan keeps 12px with a mouse and has no text under 14px on a touch screen', async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await openMapDialogsEditor(page)
    await openScanDialog(page)
    await checkDialog(page, SCAN, testInfo.project.name)
    expect(errors).toEqual([])
  })

  test('the Place on map dialog for the Place keeps 12px with a mouse and has no text under 14px on a touch screen', async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await openMapDialogsEditor(page)
    await openPlaceDialog(page)
    await checkDialog(page, PLACE_ROOT, testInfo.project.name)
    expect(errors).toEqual([])
  })
}
