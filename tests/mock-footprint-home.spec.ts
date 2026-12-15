/**
 * Home and the place switcher (wave 29, docs/factory/29-footprint-redesign/0004) in Chromium at 411 x 960: A06 for an
 * empty place, A06b1 on a phone that can't scan as you walk, A07 with its rooms, pills and the Not lined up yet tray, and
 * A08: Your places, New place with its one error, and Move for the older scans. Scan a room starts the walk in the
 * place Home shows, with no sheet first. Each screen is drawn in the dark and the light theme. The words and the model
 * are unit-tested in tests/unit/node/footprint_home.test.ts.
 *
 * The Scan server is answered here, so nothing leaves the machine and every name is made up. The No server yet banner
 * is shown only in a phone app's own bundle (https://localhost with no port, `appHasNoServer` in src/shared/
 * api-base.ts), which a dev server never is, so the unit test draws it.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-home
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLACE_SELECTION_SESSION_KEY } from '../src/shared/storage-keys'
import { scannedWhen } from '../src/ui/fp/home-copy'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

/** When a scan was captured, days before now. A scan of now is Scanned today. */
const NOW = Date.now()
const at = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString()

interface Place {
  projectId: string
  name: string
  floors: unknown[]
  areas: { areaId: string, name: string, kind: string }[]
  createdAt: number
  updatedAt: number
}

function place(projectId: string, name: string, rooms: [string, string][]): Place {
  return {
    projectId,
    name,
    floors: [],
    areas: rooms.map(([areaId, roomName]) => ({ areaId, name: roomName, kind: 'room' })),
    createdAt: 1,
    updatedAt: 1,
  }
}

function scan(scanId: string, areaId: string | null, capturedAt: string, calibrationStatus = 'verified') {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  return { scanId, filename: `${scanId}.glb`, areaId, capturedAt, calibrationStatus, localToWorld: matrix, calibratedLocalToWorld: matrix }
}

const things = (areaId: string, n: number) => Array.from({ length: n }, (_, i) => ({ thingId: `${areaId}-${i}`, areaId }))

/** Home, as A07 draws it: four rooms, 44 things, the kitchen building, the bedroom not lined up. */
const HOME = place('home', 'Home', [['living', 'Living room'], ['kitchen', 'Kitchen'], ['hall', 'Hall'], ['bedroom', 'Bedroom']])
const HOME_WORLD = {
  scans: [
    scan('s-living', 'living', at(0)),
    scan('s-kitchen', 'kitchen', at(1)),
    scan('s-hall', 'hall', at(5)),
    scan('s-bedroom', 'bedroom', at(2), 'uncalibrated'),
  ],
  things: [...things('living', 18), ...things('kitchen', 13), ...things('hall', 4), ...things('bedroom', 9)],
  jobs: [{ jobId: 'j1', type: 'splat-train', scanId: 's-kitchen', status: 'processing' }],
  editPatches: [],
}
const WORKSHOP = place('workshop', 'Workshop', [['bench', 'Workbench']])
const WORKSHOP_WORLD = { scans: [scan('s-bench', 'bench', at(4))], things: things('bench', 40), jobs: [], editPatches: [] }

interface ServerState {
  places: Place[]
  worlds: Record<string, unknown>
  /** The scans filed with no place. */
  older: string[]
  created: unknown[]
  moved: string[]
  builds: boolean
}

/** The Scan server, on the page's own origin. Each place's world, the scans with no place, New place and Move. */
async function scanServer(page: Page, options: Partial<ServerState> = {}): Promise<ServerState> {
  const state: ServerState = {
    places: [HOME, WORKSHOP],
    worlds: { home: HOME_WORLD, workshop: WORKSHOP_WORLD },
    older: [],
    created: [],
    moved: [],
    builds: true,
    ...options,
  }
  await page.route('**/projects', (route: Route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fulfill({ json: state.places })
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as { name: string }
      state.created.push(body)
      const made = place('shop', body.name, [])
      state.places = [made, ...state.places]
      return route.fulfill({ status: 201, json: made })
    }
    return route.fallback()
  })
  await page.route(/\/projects\/[^/]+\/world$/, (route: Route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!)
    if (id === 'proj-default') {
      return route.fulfill({ json: { scans: state.older.map((scanId) => scan(scanId, null, at(30))), things: [], jobs: [], editPatches: [] } })
    }
    const world = state.worlds[id]
    return world ? route.fulfill({ json: world }) : route.fulfill({ json: { scans: [], things: [], jobs: [], editPatches: [] } })
  })
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route(/\/projects\/[^/]+\/scans\/[^/]+$/, (route: Route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const parts = new URL(route.request().url()).pathname.split('/')
    const scanId = decodeURIComponent(parts[4]!)
    state.moved.push(`${decodeURIComponent(parts[2]!)}:${scanId}`)
    state.older = state.older.filter((id) => id !== scanId)
    return route.fulfill({ json: {} })
  })
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({
    json: { pipelines: [{ id: 'ingest', status: 'ready' }, { id: 'lingbot-map-reconstruct', status: state.builds ? 'ready' : 'missing' }] },
  }))
  return state
}

/**
 * Opens Home on `projectId` (none: the place the list gives first) and waits until it has read the place and knows
 * whether this phone scans as you walk. Not `data-probe`: a boot that finds no AR runtime returns before it settles.
 */
async function openHome(page: Page, options: { projectId?: string, live?: boolean } = {}): Promise<void> {
  const { projectId, live = true } = options
  // A phone that can't scan as you walk: the page is held to WebXR and Chromium here has no AR for it. Not an engine whose
  // file didn't load, which may load the next time (0016).
  const query = new URLSearchParams(live ? { mock: 'xr8' } : { ar: 'webxr', onboarding: '0' })
  if (projectId) query.set('project', projectId)
  await page.goto(`/?${query}`)
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  if (live) await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  else await expect(page.locator('#home-use-tripod')).toBeVisible({ timeout: 30_000 })
}

const rowsOf = (page: Page, list: string) => page.locator(`${list} .fp-row`)

test.describe('Home', () => {
  test.setTimeout(90_000)

  test('A06: an empty place shows its plan of dots, every way to scan and Scan a room', async ({ page }) => {
    await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
    await openHome(page)
    await expect(page.locator('#home-topbar')).toContainText('Companion Scan')
    await expect(page.locator('#home-topbar').getByRole('button', { name: 'Settings' })).toBeVisible()
    await expect(page.locator('.fp-home-banner')).toBeHidden()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await expect(page.locator('#home-place-meta')).toHaveText('No rooms yet')
    const plan = page.getByRole('img', { name: 'Home\'s plan, empty. Each room you scan joins this plan.' })
    await expect(plan).toBeVisible()
    await expect(plan).toContainText('Each room you scan joins this plan.')
    await expect(plan.locator('.fp-plan-dots svg')).toHaveCount(1)
    await expect(page.locator('#home-look-around')).toBeHidden()
    await expect(page.locator('#home-tray-heading')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: 'Ways to scan' })).toBeVisible()
    const ways = page.getByRole('list', { name: 'Ways to scan' }).locator('[data-way]:visible')
    await expect(ways.locator('.fp-row-title')).toHaveText(['Whole home', 'Object', 'Person', 'Tripod', 'Video', 'Photos'])
    await expect(ways.locator('.fp-row-meta')).toHaveText([
      'One walk through every room, saved as one plan.',
      'One thing in 3D, scanned as you circle it.',
      'A 3D recording of someone moving.',
      'The room\'s shape from 3 to 5 spots. No walking needed.',
      'The room\'s shape from a video.',
      'The room\'s shape from 20 or more photos.',
    ])
    await expect(page.locator('#home-ways-off')).toBeHidden()
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#start-ar-btn')).toHaveAccessibleName('Scan a room')
    await expect(page.locator('#home-use-tripod')).toBeHidden()

    // The last way clears the pinned button: the page scrolls under it.
    await page.locator('#home-way-photos').scrollIntoViewIfNeeded()
    const photos = await page.locator('#home-way-photos').boundingBox()
    const pinned = await page.locator('.fp-home .fp-pinned').boundingBox()
    expect(photos && pinned && photos.y + photos.height <= pinned.y + 1, 'Photos is above the pinned block').toBe(true)
  })

  test('A06 on a short screen keeps the empty plan its full height and scrolls the page', async ({ page }) => {
    // The Fold7's cover screen: the body overflows, and the plan used to shrink to its border to make room.
    await page.setViewportSize({ width: 411, height: 600 })
    await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
    await openHome(page)
    const plan = await page.locator('#home-plan').boundingBox()
    expect(plan?.height, 'the empty plan is 136 px tall').toBe(136)
    const body = await page.locator('#home-body').evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
    expect(body.scroll, 'Home\'s body scrolls instead').toBeGreaterThan(body.client)
  })

  test('a server that can\'t build rooms says so under Photos', async ({ page }) => {
    await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {}, builds: false })
    await openHome(page)
    await expect(page.locator('#home-way-photos .fp-way-rebuild')).toHaveText('localhost can\'t build rooms from these yet.', { timeout: 15_000 })
  })

  test('A06b1: with no live scanning, Use a tripod is pinned and Whole home and Object wait apart', async ({ page }) => {
    await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
    await openHome(page, { live: false })
    await expect(page.locator('#home-use-tripod')).toBeVisible()
    await expect(page.locator('#home-use-tripod')).toHaveText('Use a tripod')
    await expect(page.locator('#start-ar-btn')).toBeHidden()
    await expect(page.locator('#home-ways [data-way]:visible .fp-row-title')).toHaveText(['Tripod', 'Video', 'Photos', 'Person'])
    const off = page.locator('#home-ways-off')
    await expect(off).toBeVisible()
    await expect(off).toHaveAttribute('role', 'group')
    await expect(off.locator('.fp-row-title')).toHaveText(['Whole home', 'Object'])
    await expect(off.locator('.fp-row-meta').first()).toBeHidden()
    await expect(page.locator('#home-ways-off-why')).toHaveText('This phone can\'t scan as you walk')
    await expect(page.locator('#home-way-object')).toHaveAttribute('aria-disabled', 'true')
    await expect(off).toHaveAttribute('aria-describedby', 'home-ways-off-why')
  })

  test('A07: the rooms, their lines and pills, the tray with Line up, and Look around in 3D', async ({ page }) => {
    await scanServer(page)
    await openHome(page, { projectId: 'home' })
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 15_000 })
    await expect(page.locator('#home-plan')).toBeHidden()
    await expect(page.locator('#home-look-around')).toBeVisible()
    await expect(page.locator('#home-tray-heading')).toHaveText('Not lined up yet')
    const tray = rowsOf(page, '.fp-home-tray')
    await expect(tray.locator('.fp-row-title')).toHaveText(['Bedroom'])
    await expect(tray.locator('.fp-row-meta')).toHaveText(['Sits apart from the plan until you line it up.'])
    await expect(tray.getByRole('button', { name: 'Line up' })).toBeVisible()

    const rooms = page.getByRole('list', { name: 'Rooms' }).locator('.fp-row')
    await expect(rooms.locator('.fp-row-title')).toHaveText(['Living room', 'Kitchen', 'Hall', 'Bedroom'])
    await expect(rooms.locator('.fp-row-meta')).toHaveText([
      '18 things. Scanned today.',
      '13 things.',
      `4 things. ${scannedWhen(Date.parse(at(5)))}`,
      '9 things. Not lined up.',
    ])
    await expect(rooms.nth(1).locator('.fp-pill.is-info')).toHaveText('Building 3D model')
    await expect(page.locator('#home-rooms .fp-pill')).toHaveCount(1)
  })

  test('A08: Your places, with the open place marked and the older scans to move', async ({ page }) => {
    const server = await scanServer(page, { older: ['old-1', 'old-2', 'old-3'] })
    await openHome(page, { projectId: 'home' })
    await page.getByRole('button', { name: 'Home' }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    await expect(sheet).toBeVisible()
    const cards = sheet.locator('.fp-place')
    await expect(cards.locator('.fp-place-name')).toHaveText(['Home', 'Workshop'])
    await expect(cards.locator('.fp-place-meta')).toHaveText(['4 rooms. 44 things.', '1 room. 40 things.'], { timeout: 15_000 })
    await expect(cards.first()).toHaveAttribute('aria-current', 'true')
    await expect(cards.first().locator('.fp-row-check')).toHaveText('Open')
    await expect(sheet.getByRole('heading', { name: 'Not in a place' })).toBeVisible()
    await expect(sheet.locator('.fp-places-older .fp-row-title')).toHaveText('3 older scans')
    await expect(sheet.getByRole('button', { name: 'New place' })).toBeVisible()

    // Move: the place Home shows is picked first; another can be chosen.
    await sheet.getByRole('button', { name: 'Move to a place' }).click()
    const move = page.getByRole('dialog', { name: 'Move 3 older scans' })
    await expect(move.getByText('Choose the place they belong to.')).toBeVisible()
    await expect(move.getByRole('radio', { name: 'Home' })).toHaveAttribute('aria-checked', 'true')
    await move.getByRole('radio', { name: 'Workshop' }).click()
    await move.getByRole('button', { name: 'Move' }).click()
    await expect(move).toBeHidden()
    expect(server.moved).toEqual(['workshop:old-1', 'workshop:old-2', 'workshop:old-3'])
    await expect(sheet.locator('.fp-places-older')).toHaveCount(0, { timeout: 15_000 })

    // Open another place: Home shows it, and it is the place kept for the next visit.
    await cards.nth(1).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workshop')
    await expect(page.locator('#home-place-meta')).toHaveText('1 room. 40 things.', { timeout: 15_000 })
    expect(await page.evaluate((key) => localStorage.getItem(key), PLACE_SELECTION_SESSION_KEY)).toBe(JSON.stringify({ projectId: 'workshop' }))
  })

  test('A08: a place this account doesn\'t own is listed under Shared with you, with its role and its rooms', async ({ page }) => {
    const corner = { ...place('corner', 'Corner shop', [['front', 'Front'], ['back', 'Back room']]), access: { owned: false, role: 'viewer' } }
    await scanServer(page, {
      places: [{ ...HOME, access: { owned: true, role: 'owner' } }, corner] as Place[],
      worlds: { home: HOME_WORLD, corner: { scans: [scan('s-front', 'front', at(3)), scan('s-back', 'back', at(3))], things: things('front', 6), jobs: [], editPatches: [] } },
    })
    await openHome(page, { projectId: 'home' })
    await page.getByRole('button', { name: 'Home' }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    await expect(sheet.getByRole('list', { name: 'Your places' }).locator('.fp-place-name')).toHaveText(['Home'])
    await expect(sheet.getByRole('heading', { name: 'Shared with you' })).toBeVisible()
    const shared = sheet.getByRole('list', { name: 'Shared with you' }).locator('.fp-place')
    await expect(shared).toHaveCount(1)
    await expect(shared.locator('.fp-place-name')).toHaveText('Corner shop Can look')
    await expect(shared.locator('.fp-pill')).toHaveText('Can look')
    await expect(shared.locator('.fp-place-meta')).toHaveText('2 rooms.', { timeout: 15_000 })
    await expect(shared).toHaveAccessibleName(/^Corner shop Can look 2 rooms\.$/)
  })

  test('A08 on a phone with no place yet lists the Home a first save makes, open', async ({ page }) => {
    await scanServer(page, { places: [], worlds: {} })
    await openHome(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await page.getByRole('button', { name: 'Home' }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    const cards = sheet.locator('.fp-place')
    await expect(cards.locator('.fp-place-name')).toHaveText(['Home'])
    await expect(cards.locator('.fp-place-meta')).toHaveText(['No rooms yet'])
    await expect(cards.first()).toHaveAttribute('aria-current', 'true')
    await expect(cards.first().locator('.fp-row-check')).toHaveText('Open')
    await cards.first().click()
    await expect(sheet).toBeHidden()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
  })

  test('New place asks for a name, then makes a building and opens it on Home', async ({ page }) => {
    const server = await scanServer(page)
    await openHome(page, { projectId: 'home' })
    await page.getByRole('button', { name: 'Home' }).first().click()
    await page.getByRole('dialog', { name: 'Your places' }).getByRole('button', { name: 'New place' }).click()
    const form = page.getByRole('dialog', { name: 'New place' })
    await expect(form.getByLabel('Name')).toHaveAttribute('placeholder', 'Workshop')
    await expect(form.locator('.fp-chip')).toHaveText(['Home', 'Workshop', 'Shop', 'Rental', 'Office', 'Other'])
    await expect(form.locator('input')).toHaveCount(1)
    await form.getByRole('button', { name: 'Save place' }).click()
    await expect(form.getByText('Give the place a name.')).toBeVisible()
    await expect(form.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
    expect(server.created).toEqual([])

    await form.getByLabel('Name').fill('Corner shop')
    await form.locator('.fp-chip').getByText('Shop', { exact: true }).click()
    await form.getByRole('button', { name: 'Save place' }).click()
    await expect(form).toBeHidden()
    await expect(page.getByRole('dialog', { name: 'Your places' })).toBeHidden()
    expect(server.created).toEqual([{ name: 'Corner shop', placeType: 'building', placeKind: 'shop' }])
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Corner shop')
    await expect(page.locator('#home-place-meta')).toHaveText('No rooms yet')
    await expect(page.locator('#home-plan')).toBeVisible()
  })

  test('Scan a room starts the walk in the place Home shows, with no sheet first', async ({ page }) => {
    await scanServer(page)
    await openHome(page, { projectId: 'home' })
    await page.getByRole('button', { name: 'Home' }).first().click()
    await page.getByRole('dialog', { name: 'Your places' }).locator('.fp-place', { hasText: 'Workshop' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workshop')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('.fp-sheet')).toHaveCount(0)
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 15_000 })
    // A walk in a place lines it up with the place first.
    await expect(page.locator('#project-calibration')).toBeVisible({ timeout: 25_000 })
    expect(await page.evaluate((key) => sessionStorage.getItem(key), PLACE_SELECTION_SESSION_KEY)).toBe(JSON.stringify({ projectId: 'workshop' }))
  })
})

for (const theme of ['dark', 'light'] as const) {
  test.describe(`Home in the ${theme} theme`, () => {
    test.use({ colorScheme: theme })
    test.setTimeout(90_000)

    // On a page of its own: a page that ran the browser engine remembers that this device scans as you walk.
    test(`A06b1 is drawn (${theme})`, async ({ page }, testInfo) => {
      await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
      await openHome(page, { live: false })
      await page.screenshot({ path: testInfo.outputPath(`a06b1-${theme}.png`) })
    })

    test(`A06, A07 and A08 are drawn (${theme})`, async ({ page }, testInfo) => {
      const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`) })
      await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
      await openHome(page)
      await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
      await shot('a06')
      const background = await page.locator('#start-screen').evaluate((element) => getComputedStyle(element).backgroundColor)
      expect(background, 'Home is on the theme\'s ground').toBe(theme === 'dark' ? 'rgb(4, 22, 32)' : 'rgb(243, 250, 247)')


      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await scanServer(page, { older: ['old-1', 'old-2', 'old-3'] })
      await openHome(page, { projectId: 'home' })
      await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 15_000 })
      await shot('a07')
      await page.getByRole('button', { name: 'Home' }).first().click()
      await expect(page.getByRole('dialog', { name: 'Your places' }).locator('.fp-place-meta').nth(1)).toHaveText('1 room. 40 things.', { timeout: 15_000 })
      await shot('a08')
    })
  })
}
