/**
 * Things in Home (wave 29's 0013, the design's A23 to A23d) at 411 x 960: Home's search lists what it finds as each
 * letter is typed, says so when nothing is called that, and searches the phone's copy when the server can't be read.
 * Rooms | Things lists every thing by room under Check these. A thing opens the 3D view on it.
 *
 * The Scan server's place is routed in the page, as tests/mock-footprint-room.spec.ts routes it: Home with a Living room
 * scanned today (and once before) and a Bedroom scanned six days ago, a lamp in each. Nothing is written to the server
 * under test. Set SHOTS to a folder to keep a screenshot of each state.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { join } from 'node:path'
import { checkTheseCount, findThingIn, nothingCalled, seenIn, seenInScans, THINGS_COPY, thingsCalled } from '../src/ui/fp/home-copy'
import { PIXEL } from './support/room-glb'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const NOW = Date.now()
const TODAY = NOW - 60 * 60_000
const DAYS_AGO_6 = NOW - 6 * 86_400_000
const DAYS_AGO_9 = NOW - 9 * 86_400_000
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const place = () => ({
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }, { areaId: 'bedroom', name: 'Bedroom', kind: 'room' }],
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
})

const scan = (scanId: string, areaId: string, at: number) => ({
  scanId, projectId: 'home', areaId, filename: `${scanId}.glb`, name: scanId, glbUrl: `/scans/${scanId}.glb`, capturedAt: new Date(at).toISOString(),
  calibrationStatus: 'verified', localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, pointCount: 9000, detectionCount: 3, status: 'ready', layerIndex: [],
})

const SCANS = [scan('s-living', 'living', TODAY), scan('s-living-old', 'living', DAYS_AGO_9), scan('s-bedroom', 'bedroom', DAYS_AGO_6)]

/** One row of the place's inventory, as GET /worlds/:slug/inventory answers it. */
const row = (scanId: string, id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: `${scanId}:${id}:lod`, thingId: null, label, labelSource: 'scan', description: null, confidence: 0.92, position: { x: 0, y: 0, z: 0 },
  scanId, scanIds: [scanId],
  photos: [{ frameId: `f-${id}`, scanId, url: `/sessions/sess/keyframes/${id}.jpg`, u: 320, v: 240, width: 640, height: 480, depthM: 2 }],
  ...extra,
})

const INVENTORY = [
  row('s-living', 'lamp', 'lamp'),
  row('s-living', 'sofa', 'sofa', { description: 'Grey, three seats' }),
  row('s-living', 'desk', 'desk', { scanIds: ['s-living-old', 's-living'] }),
  row('s-living', 'curtain', 'curtain', { position: null }),
  row('s-living', 'toy', 'toy', { confidence: 0.54 }),
  row('s-bedroom', 'lamp-2', 'lamp'),
  row('s-bedroom', 'bed', 'bed'),
]

/** The Scan server; `offline` makes the inventory unreadable, as a phone with no signal finds it. */
async function scanServer(page: Page, state: { offline: boolean } = { offline: false }): Promise<void> {
  const world = {
    worldId: 'w', projectId: 'home', name: 'Home', shareSlug: 'project-home', scans: SCANS, things: [], thingObservations: [], members: [], comments: [],
    jobs: [], editPatches: [], createdAt: new Date(DAYS_AGO_9).toISOString(), updatedAt: new Date(TODAY).toISOString(), patchRevision: 0,
  }
  await page.addInitScript(() => localStorage.setItem('companion-scan-onboarded', '1'))
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [place()] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: place() }) : route.fallback()))
  await page.route(/\/projects\/home\/world$/, (route: Route) => route.fulfill({ json: world }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => (state.offline ? route.abort('internetdisconnected') : route.fulfill({ json: INVENTORY })))
  await page.route('**/sessions/sess/keyframes/*', (route: Route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({ json: { pipelines: [{ id: 'ingest', status: 'ready' }] } }))
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS']
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  await openThings(page)
}

/** The search is on Things. */
async function openThings(page: Page): Promise<void> {
  await page.locator('#home-switch').getByRole('radio', { name: THINGS_COPY.things }).click({ timeout: 30_000 })
  await expect(page.locator('#home-search')).toBeVisible()
}

const answers = (page: Page) => page.locator('#home-search-list .fp-row')

test.describe('Things in Home', () => {
  test.setTimeout(90_000)
  test.use({ serviceWorkers: 'block' })

  test('A23b: the search lists what it finds as you type, newest first, and Clear puts Home back', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    const input = page.locator('#home-search-input')
    await expect(input).toHaveAttribute('placeholder', findThingIn('Home'))
    await expect(input).toHaveCSS('font-size', '17px')
    await input.fill('lam')
    await expect(page.locator('#home-search-say')).toHaveText(thingsCalled(2, 'lam'))
    await input.fill('lamp')
    await expect(page.locator('#home-search-say')).toHaveText(thingsCalled(2, 'lamp'))
    await expect(answers(page).locator('.fp-row-title')).toHaveText(['Lamp', 'Lamp'])
    await expect(answers(page).locator('.fp-row-meta')).toHaveText([seenIn('Living room', TODAY, NOW), seenIn('Bedroom', DAYS_AGO_6, NOW)])
    await expect(page.locator('#home-search-offline')).toBeHidden()
    // The list steps aside while answers show, and the tabs stay.
    for (const id of ['#home-place-meta', '#home-things', '#home-rooms']) await expect(page.locator(id)).toBeHidden()
    await expect(page.locator('#home-switch')).toBeVisible()
    await shot(page, 'A23b-search')

    // A word that is the start of a description's word finds it too.
    await input.fill('grey')
    await expect(answers(page).locator('.fp-row-title')).toHaveText(['Sofa'])

    await page.locator('#home-search-clear').click()
    await expect(input).toHaveValue('')
    await expect(page.locator('#home-search-answers')).toBeHidden()
    await expect(page.locator('#home-things')).toBeVisible()
  })

  test('A23c: nothing called that says so and offers another word', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await page.locator('#home-search-input').fill('drill')
    await expect(page.locator('#home-search-say')).toHaveText(nothingCalled('drill', 'Home'))
    await expect(answers(page)).toHaveCount(0)
    await shot(page, 'A23c-none')
  })

  test('A23d: with the server out of reach, the search reads what is on this phone', async ({ page }) => {
    const state = { offline: false }
    await scanServer(page, state)
    await openHome(page)
    // The first visit keeps the things on the phone.
    await page.locator('#home-search-input').fill('lamp')
    await expect(answers(page)).toHaveCount(2)
    state.offline = true
    await page.reload()
    await openThings(page)
    await page.locator('#home-search-input').fill('lamp')
    await expect(page.locator('#home-search-offline')).toHaveText(THINGS_COPY.offline)
    await expect(page.locator('#home-search-say')).toHaveText(thingsCalled(2, 'lamp'))
    await expect(answers(page).locator('.fp-row-meta')).toHaveText([seenIn('Living room', TODAY, NOW), seenIn('Bedroom', DAYS_AGO_6, NOW)])
    await shot(page, 'A23d-offline')
  })

  test('A23: Things lists every thing by room under Check these, and Check these opens them', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await expect(page.locator('#home-rooms')).toBeHidden()
    const things = page.locator('#home-things')
    await expect(things).toBeVisible()
    await expect(page.locator('#home-things-check .fp-row-title')).toHaveText(checkTheseCount(2))
    await expect(things.locator('.fp-things-room')).toHaveText(['Living room', 'Bedroom'])
    await expect(things.locator('.fp-things-count')).toHaveText(['3', '2'])
    const living = things.getByRole('list', { name: 'Living room' }).locator('.fp-row')
    await expect(living.locator('.fp-row-title')).toHaveText(['Desk', 'Lamp', 'Sofa'])
    await expect(living.filter({ hasText: 'Sofa' }).locator('.fp-row-meta')).toHaveText('Grey, three seats')
    await expect(living.filter({ hasText: 'Desk' }).locator('.fp-row-meta')).toHaveText(seenInScans(2, TODAY, NOW))
    await shot(page, 'A23-things')

    await page.locator('#home-things-check').click()
    const sheet = page.locator('#home-check-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.fp-check-room')).toHaveText(['Living room'])
    await expect(sheet.locator('#home-check-these')).toContainText('Curtain')
    await expect(sheet.locator('#home-check-these')).toContainText('Is this a toy?')
    await shot(page, 'A23-check-these')
  })

  test('A23: a thing opens the 3D view on it', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await page.locator('#home-search-input').fill('sofa')
    await answers(page).first().click()
    await page.waitForURL(/\/editor\?/, { timeout: 30_000 })
    const url = new URL(page.url())
    expect(url.searchParams.get('project')).toBe('home')
    expect(url.searchParams.get('scan')).toBe('s-living')
    expect(url.searchParams.get('thing')).toBe('sofa')
  })
})
