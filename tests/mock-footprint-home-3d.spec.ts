/**
 * Home in 3D (wave 29's 0013, the design's A24) at 411 x 960: Look around in 3D on Home with two rooms or more opens
 * every lined-up room together, each named on a glass plate. A tap on a room picks it and its card opens that room's 3D
 * view; the room not lined up says so with Line up. Plan draws the rooms at one scale and Show switches each room off.
 * Back lands on Home. On a computer the same address is today's editor.
 *
 * The Scan server's place is routed in the page, as tests/mock-footprint-3d-view.spec.ts routes it: Home with a Living
 * room, a Kitchen and a Hall lined up side by side and a Bedroom that isn't. Nothing is written to the server under
 * test. Set SHOTS to a folder to keep a screenshot of each state.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { join } from 'node:path'
import { SHARE_COPY, shareTitle } from '../src/ui/fp/share-copy'
import { HOME_VIEW_COPY, notShown, openingPlace, openRoom, placeIn3d, roomThings, VIEW_COPY } from '../src/ui/fp/view-copy'
import type { Thing } from '../src/world/types'
import { roomGlb, type GlbThing } from './support/room-glb'
import { pageZoom, pinch } from './support/touch'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors({ filter: 'all' })).map((error) => error.message)).toEqual([])
})

const NOW = Date.now()
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString()
/** A scan's matrix: the room's middle `x` and `z` metres from the Living room's. */
const moved = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]

const box = (id: string, label: string, at: [number, number, number], size: [number, number, number]): GlbThing =>
  ({ id, label, confidence: 0.93, size, at })

/** Each room's scan: its things as boxes, and where it sits. The rooms are 4 x 3 m with a 0.2 m wall between them. */
const ROOMS = [
  { scanId: 's-living', areaId: 'living', name: 'Living room', matrix: moved(0, 0), hours: 1, status: 'verified', things: [box('sofa', 'sofa', [-0.8, 0.45, -1], [2, 0.9, 0.9]), box('tv', 'TV', [0, 1.3, -1.45], [1.2, 0.7, 0.1])] },
  { scanId: 's-kitchen', areaId: 'kitchen', name: 'Kitchen', matrix: moved(4.2, 0), hours: 30, status: 'verified', things: [box('table', 'table', [0, 0.38, 0], [1.4, 0.75, 0.9])] },
  { scanId: 's-hall', areaId: 'hall', name: 'Hall', matrix: moved(0, -3.2), hours: 120, status: 'provisional', things: [box('coat-rack', 'coat rack', [1.5, 0.9, 1.2], [0.4, 1.8, 0.4])] },
  { scanId: 's-bedroom', areaId: 'bedroom', name: 'Bedroom', matrix: moved(-9, 0), hours: 48, status: 'uncalibrated', things: [box('bed', 'bed', [0, 0.3, 0], [2, 0.6, 1.6])] },
] as const

const GLBS = new Map<string, Buffer>(ROOMS.map((room) => [room.scanId, roomGlb(room.things)]))

const place = () => ({
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: ROOMS.map((room) => ({ areaId: room.areaId, name: room.name, kind: 'room' })),
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
})

/** Home's counts, as A07 has them: 18, 13, 4 and 9 things. */
const COUNTS: Record<string, number> = { living: 18, kitchen: 13, hall: 4, bedroom: 9 }
const things = ROOMS.flatMap((room) => Array.from({ length: COUNTS[room.areaId]! }, (_, i): Thing => ({
  thingId: `${room.areaId}-${i}`, areaId: room.areaId, firstSeenScanId: room.scanId, lastSeenScanId: room.scanId,
  worldId: 'w', canonicalLabel: `${room.name} item ${i}`, representativeTargetId: `${room.scanId}:item-${i}`,
  position: { x: room.matrix[12]! + (i % 5) * 0.3, y: 0.5, z: room.matrix[14]! + Math.floor(i / 5) * 0.3 },
  observationIds: [], createdAt: at(room.hours), updatedAt: at(room.hours), origin: 'user',
})))

/** The same things as `GET /worlds/:slug/inventory` lists them, which Home and Home in 3D count. */
const inventory = things.map((thing) => ({
  id: `${thing.firstSeenScanId}:${thing.thingId}:lod`, thingId: thing.thingId, label: thing.canonicalLabel, labelSource: 'scan',
  description: null, confidence: 0.92, position: thing.position, scanId: thing.firstSeenScanId, scanIds: [thing.firstSeenScanId], photos: [],
}))

async function scanServer(page: Page, { linedUp = true } = {}): Promise<void> {
  const world = {
    worldId: 'w', projectId: 'home', name: 'Home', shareSlug: 'project-home',
    // Not lined up, the rooms stand on the server's 3 m grid, closer than they are wide.
    scans: ROOMS.map((room, index) => ({
      scanId: room.scanId, projectId: 'home', areaId: room.areaId, filename: `${room.scanId}.glb`, name: room.name, glbUrl: `/scans/${room.scanId}.glb`,
      capturedAt: at(room.hours), calibrationStatus: linedUp ? room.status : 'uncalibrated', localToWorld: linedUp ? room.matrix : moved(index * 3, 0), calibratedLocalToWorld: linedUp ? room.matrix : moved(index * 3, 0),
      pointCount: 9000, detectionCount: room.things.length, status: 'ready', layerIndex: [],
    })),
    things, thingObservations: [], members: [], comments: [], jobs: [], editPatches: [], createdAt: at(200), updatedAt: at(1), patchRevision: 0,
  }
  await page.addInitScript(() => localStorage.setItem('companion-scan-onboarded', '1'))
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [place()] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: place() }) : route.fallback()))
  await page.route(/\/projects\/home\/world$/, (route: Route) => route.fulfill({ json: world }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/jobs', (route: Route) => route.fulfill({ json: [] }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => route.fulfill({ json: inventory }))
  await page.route(/\/scans\/(s-[a-z]+)\.glb(\?.*)?$/, (route: Route) => {
    const id = /\/scans\/(s-[a-z]+)\.glb/.exec(route.request().url())?.[1] ?? ''
    const glb = GLBS.get(id)
    return route.request().method() === 'GET' && glb ? route.fulfill({ contentType: 'model/gltf-binary', body: glb }) : route.fallback()
  })
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS']
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

/** Home in 3D at its own address, once the rooms are drawn. */
async function openHome3d(page: Page): Promise<void> {
  await page.goto('/editor?project=home&view=home')
  await expect(page.locator('#room-view')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#room-view-opening')).toBeHidden({ timeout: 60_000 })
  await expect(page.locator('#room-view-failed')).toBeHidden()
}

const labels = (page: Page) => page.locator('.room-view-room-label:not(.is-hidden)')

test.describe('Home in 3D', () => {
  test.setTimeout(120_000)
  test.use({ serviceWorkers: 'block' })

  test('A24: Look around in 3D on Home opens every lined-up room, named, with the room not lined up', async ({ page }) => {
    await scanServer(page)
    await page.goto('/?mock=xr8&project=home')
    await expect(page.locator('#home-look-around')).toBeVisible({ timeout: 30_000 })
    await page.locator('#home-look-around').click()
    await page.waitForURL(/\/editor\?project=home&view=home$/, { timeout: 30_000 })
    await expect(page.locator('#room-view-title')).toHaveText(placeIn3d('Home'), { timeout: 30_000 })
    await expect(page.locator('#room-view-back-label')).toHaveText('Home')
    const opening = page.locator('#room-view-opening')
    if (await opening.isVisible()) await expect(opening).toContainText(openingPlace('Home', 3, 35))
    await expect(opening).toBeHidden({ timeout: 60_000 })
    await expect(page.locator('#room-view-mode')).toBeHidden()
    await expect(page.locator('#room-view-tools button')).toHaveText([VIEW_COPY.plan, VIEW_COPY.measure, VIEW_COPY.show, VIEW_COPY.recenter])
    await expect(page.locator('#room-view-not-shown')).toContainText(notShown('Bedroom'))
    await expect(page.locator('#room-view-line-up')).toHaveText(HOME_VIEW_COPY.lineUp)
    await expect(page.locator('#room-view-room-card')).toBeHidden()
    // Three rooms named over their dots, in Home's order; the Bedroom isn't drawn.
    await expect(labels(page)).toHaveText(['Living room', 'Kitchen', 'Hall'], { timeout: 15_000 })
    await expect(page.locator('.label3d', { hasText: /^Bed$/ })).toHaveCount(0)
    // The plates are placed first: a thing's chip that would cover one gives way, as the design's names do.
    const plates = await labels(page).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
    const chips = await page.locator('.label3d:not(.is-hidden)').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
    const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    expect(chips.filter((chip) => plates.some((plate) => overlaps(chip, plate)))).toEqual([])
    // The not lined up card sits over the tool bar, the compass above it.
    const card = (await page.locator('#room-view-not-shown').boundingBox())!
    const tools = (await page.locator('#room-view-tools').boundingBox())!
    const compass = (await page.locator('#room-view-compass').boundingBox())!
    expect(card.y + card.height).toBeLessThanOrEqual(tools.y)
    expect(compass.y + compass.height).toBeLessThanOrEqual(card.y)
    await shot(page, 'A24-home-in-3d')
  })

  test('with no room lined up the view shows each room side by side, and says so', async ({ page }) => {
    await scanServer(page, { linedUp: false })
    await openHome3d(page)
    await expect.poll(async () => (await labels(page).allTextContents()).sort(), { timeout: 15_000 }).toEqual(['Bedroom', 'Hall', 'Kitchen', 'Living room'])
    await expect(page.locator('#room-view-not-shown')).toContainText(HOME_VIEW_COPY.apart)
    await expect(page.locator('#room-view-line-up')).toBeVisible()
    // Two rows of two, each clear of the next: on the 3 m grid the four names stand in one line.
    const at = new Map<string, { x: number, y: number }>()
    for (const label of await labels(page).all()) {
      const box = (await label.boundingBox())!
      at.set((await label.textContent())!, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    }
    const apart = (a: string, b: string): number => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y)
    const names = [...at.keys()]
    const nearest = Math.min(...names.flatMap((a, i) => names.slice(i + 1).map((b) => apart(a, b))))
    const furthest = Math.max(...names.flatMap((a, i) => names.slice(i + 1).map((b) => apart(a, b))))
    expect(nearest).toBeGreaterThan(80)
    expect(furthest / nearest).toBeLessThan(2.5)
  })

  for (const [device, size] of [['phone', { width: 411, height: 960 }], ['tablet', { width: 1376, height: 1032 }]] as const) {
    test(`on a ${device} the rooms open clear of the bar and the cards`, async ({ page }) => {
      await page.setViewportSize(size)
      await scanServer(page)
      await openHome3d(page)
      await expect(labels(page)).toHaveText(['Living room', 'Kitchen', 'Hall'], { timeout: 15_000 })
      // One card at a time: the gestures wait while there is a room to line up.
      await expect(page.locator('#room-view-not-shown')).toBeVisible()
      await expect(page.locator('#room-view-hint')).toBeHidden()
      const bar = (await page.locator('.room-view-bar').boundingBox())!
      const foot = (await page.locator('.room-view-foot').boundingBox())!
      const boxes = await Promise.all((await labels(page).all()).map((label) => label.boundingBox()))
      const top = Math.min(...boxes.map((box) => box!.y)), bottom = Math.max(...boxes.map((box) => box!.y + box!.height))
      expect(top).toBeGreaterThan(bar.y + bar.height)
      expect(bottom).toBeLessThan(foot.y)
      // In the middle of what is free, not of the screen.
      expect(Math.abs((top + bottom) / 2 - (bar.y + bar.height + foot.y) / 2)).toBeLessThan(size.height * 0.06)
    })
  }

  test('A24: a tap on a room picks it, dims the others and opens its card; the plate again puts them back', async ({ page }) => {
    await scanServer(page)
    await openHome3d(page)
    const living = labels(page).filter({ hasText: 'Living room' })
    await living.click()
    await expect(page.locator('#room-view-room-words')).toHaveText(roomThings('Living room', 18))
    await expect(page.locator('#room-view-open-room')).toHaveText(openRoom('Living room'))
    await expect(living).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.room-view-room-label.is-dim')).toHaveText(['Kitchen', 'Hall'])
    // The room card sits 12 px over the tool bar and the not lined up card 8 px over it.
    const room = (await page.locator('#room-view-room-card').boundingBox())!
    const card = (await page.locator('#room-view-not-shown').boundingBox())!
    const tools = (await page.locator('#room-view-tools').boundingBox())!
    expect(Math.round(tools.y - (room.y + room.height))).toBe(12)
    expect(Math.round(room.y - (card.y + card.height))).toBe(8)
    await shot(page, 'A24-room-picked')

    await living.click()
    await expect(page.locator('#room-view-room-card')).toBeHidden()
    await expect(page.locator('.room-view-room-label.is-dim')).toHaveCount(0)

    // A tap on another room's plate picks that one; a tap on empty dark above the rooms puts them back.
    await labels(page).filter({ hasText: 'Kitchen' }).click()
    await expect(page.locator('#room-view-room-words')).toHaveText(roomThings('Kitchen', 13))
    const canvas = (await page.locator('#viewport canvas').first().boundingBox())!
    await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + 90)
    await expect(page.locator('#room-view-room-card')).toBeHidden()
  })

  test('A24: Open Living room opens its 3D view and Line up opens lining up the Bedroom', async ({ page }) => {
    await scanServer(page)
    await openHome3d(page)
    await labels(page).filter({ hasText: 'Living room' }).click()
    await page.locator('#room-view-open-room').click()
    await page.waitForURL(/\/editor\?project=home&scan=s-living$/)
    await expect(page.locator('#room-view-back-label')).toHaveText('Living room', { timeout: 30_000 })

    await openHome3d(page)
    await page.locator('#room-view-line-up').click()
    await page.waitForURL(/\/editor\?project=home&scan=s-bedroom&edit=1$/)
  })

  test('A24: a dropped editor dependency on first opening still brings up Home once', async ({ page }) => {
    await scanServer(page)
    let requests = 0
    await page.route('**/src/viewer/scan-health.ts*', (route) => ++requests === 1 ? route.abort('connectionreset') : route.fallback())
    await openHome3d(page)
    await expect(labels(page)).toHaveText(['Living room', 'Kitchen', 'Hall'])
    expect(requests).toBe(2)
    expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
    await expect(page).toHaveURL(/\/editor\?project=home&view=home$/)
  })

  test('A24: a second interrupted opening stops at Try again, which opens the same Home', async ({ page }) => {
    await scanServer(page)
    let requests = 0
    await page.route('**/src/viewer/viewer.ts*', (route) => ++requests <= 2 ? route.abort('connectionreset') : route.fallback())
    await page.goto('/editor?project=home&view=home')
    const opening = page.locator('#loading-overlay')
    await expect(opening.locator('#loading-text')).toHaveText('The editor could not open.')
    await expect(opening.locator('.spinner')).toBeHidden()
    expect(requests).toBe(2)
    await opening.getByRole('button', { name: 'Try again' }).click()
    await expect(labels(page)).toHaveText(['Living room', 'Kitchen', 'Hall'], { timeout: 30_000 })
    await expect(page).toHaveURL(/\/editor\?project=home&view=home$/)
    expect(requests).toBe(3)
  })

  test('A24: Plan draws the rooms at one scale and Show switches a room off', async ({ page }) => {
    await scanServer(page)
    await openHome3d(page)
    await page.locator('#room-view-tool-plan').click()
    const plan = page.locator('#room-view-plan-place')
    await expect(plan).toBeVisible()
    for (const name of ['Living room', 'Kitchen', 'Hall']) await expect(plan).toContainText(name)
    await expect(plan).not.toContainText('Bedroom')
    await shot(page, 'A24-plan')
    // Two fingers zoom the plan, not the page.
    const drawing = plan.locator('.fp-footprint')
    const box = (await drawing.boundingBox())!
    const tile = async () => (await drawing.locator('.fp-floor').first().boundingBox())!.width
    const whole = await tile()
    await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 80, 160)
    await expect(drawing).toHaveClass(/is-zoomed/)
    await expect.poll(tile).toBeGreaterThan(whole * 1.5)
    expect(await pageZoom(page)).toBe(1)
    await shot(page, 'A24-plan-zoomed')
    await page.locator('#room-view-tool-plan').click()

    await page.locator('#room-view-tool-show').click()
    const show = page.locator('#room-view-show')
    await expect(show.locator('.room-view-show-group')).toHaveText(HOME_VIEW_COPY.rooms)
    for (const name of ['Living room', 'Kitchen', 'Hall']) await expect(show.getByRole('switch', { name, exact: true })).toHaveAttribute('aria-checked', 'true')
    await expect(show.getByRole('switch', { name: 'Bedroom' })).toHaveCount(0)
    await expect(page.locator('#room-view-scans')).toHaveCount(0)
    await page.locator('#room-view-room-kitchen').click()
    await expect(page.locator('#room-view-room-kitchen')).toHaveAttribute('aria-checked', 'false')
    await page.keyboard.press('Escape')
    await expect(labels(page)).toHaveText(['Living room', 'Hall'])
    await expect(page.locator('.label3d:not(.is-hidden)', { hasText: 'Table' })).toHaveCount(0)
  })

  test('A23: a thing from Home\'s Things opens its sheet in its room\'s 3D view', async ({ page }) => {
    await scanServer(page)
    await page.goto('/editor?project=home&scan=s-living&thing=sofa')
    await expect(page.locator('#room-view-opening')).toBeHidden({ timeout: 60_000 })
    const sheet = page.locator('#room-view-thing')
    await expect(sheet).toBeVisible({ timeout: 15_000 })
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Sofa')
    await expect(sheet).toContainText('Living room, Home')
  })

  test('A29: Share from Home in 3D is the place\'s, with no room in its link', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await scanServer(page)
    await page.route('**/worlds/project-home/share', (route: Route) => route.fulfill({ json: { role: 'editor', links: { viewer: 'https://beta-red.example/editor?world=project-home&token=tok-viewer' } } }))
    await page.route('**/memory/status', (route: Route) => route.fulfill({ json: { enabled: true } }))
    await openHome3d(page)
    await page.locator('#room-view-share').click()
    const sheet = page.locator('#share-sheet')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(shareTitle('Home'))
    await sheet.getByRole('button', { name: SHARE_COPY.copyLink }).click()
    await expect(page.locator('.fp-toast')).toContainText(SHARE_COPY.linkCopied)
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://beta-red.example/editor?world=project-home&token=tok-viewer')
  })

  test('A24: Back goes to Home', async ({ page }) => {
    await scanServer(page)
    await openHome3d(page)
    await page.locator('#room-view-back').click()
    await page.waitForURL((url) => url.pathname === '/')
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  })
})

test.describe('Home in 3D on a computer', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1, serviceWorkers: 'block' })

  test('the same address is the editor', async ({ page }) => {
    await scanServer(page)
    await page.goto('/editor?project=home&view=home')
    await expect(page.locator('#sidebar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-view')).toHaveCount(0)
  })
})
