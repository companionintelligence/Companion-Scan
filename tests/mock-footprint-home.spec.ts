/**
 * Home and the place switcher (wave 29, docs/factory/29-footprint-redesign/0004) in Chromium at 411 x 960: A06 for an
 * empty place, A06b1 on a phone that can't scan as you walk, A07 with its plan, rooms, pills and the Not lined up yet tray, and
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
import { join } from 'node:path'
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLACE_SELECTION_SESSION_KEY, PROJECTS_DB_NAME } from '../src/shared/storage-keys'
import { scannedWhen } from '../src/ui/fp/home-copy'
import { roomGlb } from './support/room-glb'
import { pageZoom, pinch } from './support/touch'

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

/** `x` and `z` are where the middle of the scan's room stands in the place, in metres. */
function scan(scanId: string, areaId: string | null, capturedAt: string, calibrationStatus = 'verified', x = 0, z = 0) {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]
  return { scanId, filename: `${scanId}.glb`, areaId, capturedAt, calibrationStatus, localToWorld: matrix, calibratedLocalToWorld: matrix }
}

const things = (areaId: string, n: number) => Array.from({ length: n }, (_, i) => ({ thingId: `${areaId}-${i}`, areaId }))

/** Home, as A07 draws it: four rooms, 44 things, the kitchen building, the bedroom not lined up. */
const HOME = place('home', 'Home', [['living', 'Living room'], ['kitchen', 'Kitchen'], ['hall', 'Hall'], ['bedroom', 'Bedroom']])
const HOME_WORLD = {
  scans: [
    scan('s-living', 'living', at(0), 'verified', 2.5, 2),
    scan('s-kitchen', 'kitchen', at(1), 'verified', 6.9, 1.5),
    scan('s-hall', 'hall', at(5), 'verified', 6.65, 3.85),
    scan('s-bedroom', 'bedroom', at(2), 'uncalibrated'),
  ],
  things: [...things('living', 18), ...things('kitchen', 13), ...things('hall', 4), ...things('bedroom', 9)],
  jobs: [{ jobId: 'j1', type: 'splat-train', scanId: 's-kitchen', status: 'processing' }],
  editPatches: [],
}
/** The design's rooms, across and deep in metres: half metre tiles make the living room 10 by 8 and the hall 6 by 3. */
const HOME_MODELS: Record<string, [number, number]> = { 's-living': [5, 4], 's-kitchen': [3.5, 3], 's-hall': [3, 1.4], 's-bedroom': [5, 4] }
const PLACE_MODELS: Record<string, [number, number]> = { ...HOME_MODELS, 's-bench': [4, 3] }
/** The design's 44 things, spread over each room's floor from its corner in the place. */
const HOME_INVENTORY = ([['living', 18, 0, 0], ['kitchen', 13, 5.15, 0], ['hall', 4, 5.15, 3.15], ['bedroom', 9, 0, 0]] as const).flatMap(([room, n, left, top]) => {
  const [across, deep] = HOME_MODELS[`s-${room}`]!
  return Array.from({ length: n }, (_, i) => ({
    id: `s-${room}:t${i}:lod`, thingId: null, label: `thing ${i}`, labelSource: 'scan', description: null, confidence: 0.9,
    position: { x: left + across * ((i * 0.37 + 0.12) % 1), y: 0.5, z: top + deep * ((i + 0.5) / n) }, scanId: `s-${room}`, scanIds: [`s-${room}`], facts: null, photos: [],
  }))
})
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
  /** Each scan's model by its id: how big its room is. A scan that isn't here has none. */
  models: Record<string, [number, number]>
  /** Each place's inventory. */
  inventories: Record<string, unknown[]>
  /** The floor plans the server has drawn from the walls a phone measured, by scan. */
  plans: Record<string, unknown>
}

/** A floor plan as server/floor_plan.ts writes it, for a room of this size round its scan's middle: a door and a window. */
function wallPlan(across: number, deep: number, furniture: [number, number, number, number][] = []) {
  const [w, d] = [across / 2, deep / 2]
  return {
    version: 1, frame: 'scan', units: 'm', floorY: 0, areaM2: across * deep,
    walls: [{ x1: -w, y1: d, x2: w, y2: d }, { x1: w, y1: d, x2: w, y2: -d }, { x1: w, y1: -d, x2: -w, y2: -d }, { x1: -w, y1: -d, x2: -w, y2: d }],
    openings: [{ kind: 'door', x1: w, y1: 0.1, x2: w, y2: -0.8 }, { kind: 'window', x1: -0.7, y1: d, x2: 0.7, y2: d }],
    rooms: [{ method: 'wall-loop', polygon: [[-w, d], [w, d], [w, -d], [-w, -d]] }],
    objects: furniture.map(([x, z, wide, long]) => ({ footprint: [[x, -z], [x + wide, -z], [x + wide, -z - long], [x, -z - long]] })),
  }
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
    models: {},
    inventories: {},
    plans: {},
    ...options,
  }
  await page.route(/\/scans\/[^/]+\.floor-plan\.(manifest\.)?json/, (route: Route) => {
    const [, id, manifest] = /\/scans\/([^/]+)\.floor-plan\.(manifest\.)?json/.exec(route.request().url())!
    const plan = state.plans[id!]
    if (!plan) return route.fulfill({ status: 204 })
    return route.fulfill({ json: manifest ? { status: 'ok', createdAt: at(0) } : plan })
  })
  await page.route(/\/scans\/[^/]+\.glb$/, (route: Route) => {
    const size = state.models[new URL(route.request().url()).pathname.split('/').at(-1)!.replace(/\.glb$/, '')]
    if (route.request().method() !== 'GET') return route.fallback()
    return size
      ? route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb([], ...size) })
      : route.fulfill({ status: 404, json: {} })
  })
  await page.route(/\/worlds\/project-[^/]+\/inventory$/, (route: Route) => {
    const rows = state.inventories[new URL(route.request().url()).pathname.split('/')[2]!.replace(/^project-/, '')]
    return rows ? route.fulfill({ json: rows }) : route.fallback()
  })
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
 * Opens Home on `projectId` (none: the place this phone opens on by itself) and waits until it has read the place and knows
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
    await expect(page.locator('#home-way-person')).toHaveCount(0)
    await expect(ways.locator('.fp-row-title')).toHaveText(['Whole home', 'Object', 'Tripod', 'Video', 'Photos'])
    await expect(ways.locator('.fp-row-meta')).toHaveText([
      'One walk through every room, saved as one plan.',
      'One thing in 3D, scanned as you circle it.',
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
    await expect(page.locator('#home-ways [data-way]:visible .fp-row-title')).toHaveText(['Tripod', 'Video', 'Photos'])
    await expect(page.locator('#home-way-person')).toHaveCount(0)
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

  test('A07: the plan draws the lined-up rooms, two fingers zoom it and a tap on a room opens its page', async ({ page }) => {
    await scanServer(page, { models: HOME_MODELS, inventories: { home: HOME_INVENTORY } })
    await openHome(page, { projectId: 'home' })
    const plan = page.locator('#home-plan')
    const drawing = plan.getByRole('img', { name: 'Plan of Home: Living room, Kitchen and Hall.' })
    await expect(drawing).toBeVisible({ timeout: 15_000 })
    await expect(drawing.locator('.fp-room')).toHaveText(['Living room', 'Kitchen', 'Hall'])
    // A map of the rooms and no more: not the tiles they were walked in, nor a dot for each thing.
    await expect(drawing.locator('.fp-floor')).toHaveCount(3)
    await expect(drawing.locator(':is(.fp-seen, .fp-dot)')).toHaveCount(0)
    // As A07 draws it: the page's width and as tall as the rooms need, about 20 px a tile.
    const box = (await plan.boundingBox())!
    expect(Math.round(box.width)).toBe(379)
    expect(Math.abs(box.height - 218)).toBeLessThan(4)

    // Each row has its room's footprint. The bedroom's has the dashed edge, on its row and in the tray.
    const rows = page.getByRole('list', { name: 'Rooms' }).locator('.fp-row')
    await expect(rows.locator('.fp-thumb-room svg')).toHaveCount(4)
    await expect(rows.nth(3).locator('.fp-dash')).toHaveCount(1)
    await expect(page.locator('#home-rooms .fp-dash')).toHaveCount(1)
    await expect(page.locator('.fp-home-tray .fp-dash')).toHaveCount(1)

    const tile = drawing.locator('.fp-floor').first()
    const whole = (await tile.boundingBox())!.width
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await pinch(page, middle, 80, 150)
    await expect.poll(async () => (await tile.boundingBox())!.width).toBeGreaterThan(whole * 1.5)
    expect(await pageZoom(page), 'the page keeps its size').toBe(1)
    await expect(page.locator('#room-page-title'), 'a pinch that ends on a room is not a tap on it').toHaveCount(0)
    await pinch(page, middle, 150, 60)
    await expect.poll(async () => Math.round((await tile.boundingBox())!.width)).toBe(Math.round(whole))

    const hall = (await drawing.locator('.fp-room', { hasText: 'Hall' }).boundingBox())!
    await page.touchscreen.tap(hall.x + hall.width / 2, hall.y + hall.height / 2)
    await expect(page.locator('#room-page-title')).toHaveText('Hall')
  })

  test('A07: rooms the phone measured are drawn with their walls, doors, windows and furniture', async ({ page }) => {
    await scanServer(page, {
      models: HOME_MODELS, inventories: { home: HOME_INVENTORY },
      plans: {
        's-living': wallPlan(5, 4, [[-2.3, 1, 2.2, 0.9], [-1.8, -0.2, 1.1, 0.6]]),
        's-kitchen': wallPlan(3.5, 3, [[-1.7, -1.45, 2.6, 0.6], [-0.4, 0.2, 1.4, 0.8]]),
      },
    })
    await openHome(page, { projectId: 'home' })
    const drawing = page.locator('#home-plan').getByRole('img', { name: 'Plan of Home: Living room, Kitchen and Hall.' })
    await expect(drawing).toBeVisible({ timeout: 15_000 })
    await expect(drawing.locator('.fp-edge.is-measured')).toHaveCount(2)
    await expect(drawing.locator('.fp-edge')).toHaveCount(3)
    await expect(drawing.locator('.fp-map-wall')).toHaveCount(8)
    await expect(drawing.locator('.fp-window')).toHaveCount(2)
    await expect(drawing.locator('.fp-gap')).toHaveCount(4)
    const shots = process.env['SHOTS']
    if (shots) for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ path: join(shots, `A07-map-${colorScheme}.png`) })
    }
  })

  test('A07: a place whose one room isn\'t lined up draws that room', async ({ page }) => {
    await scanServer(page, {
      worlds: { home: HOME_WORLD, workshop: { ...WORKSHOP_WORLD, scans: [scan('s-bench', 'bench', at(4), 'uncalibrated', 80, 90)] } },
      models: { 's-bench': [4, 3] },
    })
    await openHome(page, { projectId: 'workshop' })
    const drawing = page.locator('#home-plan').getByRole('img', { name: 'Plan of Workshop: Workbench.' })
    await expect(drawing).toBeVisible({ timeout: 15_000 })
    await expect(drawing.locator('.fp-floor')).toHaveCount(1)
    await expect(page.locator('.fp-home-tray')).toBeHidden()
    // 28 px for half a metre and no more: one small room isn't blown up to the page's width.
    expect((await drawing.locator('.fp-floor').boundingBox())!.width).toBeLessThanOrEqual(28 * 8 + 1)
  })

  test('A08: Your places, with the open place marked and the older scans to move', async ({ page }) => {
    const server = await scanServer(page, { older: ['old-1', 'old-2', 'old-3'], models: PLACE_MODELS })
    const asked: string[] = []
    page.on('request', (request) => { if (request.url().endsWith('/scans/s-bench.glb')) asked.push(request.method()) })
    await openHome(page, { projectId: 'home' })
    await expect(page.locator('#home-plan').getByRole('img')).toBeVisible({ timeout: 15_000 })
    expect(asked, 'another place\'s rooms are read only for its card').toEqual([])
    await page.getByRole('button', { name: 'Home' }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    await expect(sheet).toBeVisible()
    const cards = sheet.locator('.fp-place')
    // Each card has its place's plan at 64 px: Home's three lined-up rooms and the Workshop's one.
    await expect(cards.nth(0).locator('.fp-place-plan .fp-place-room')).toHaveCount(3)
    await expect(cards.nth(1).locator('.fp-place-plan .fp-floor')).toHaveCount(1, { timeout: 15_000 })
    await expect(cards.locator('.fp-place-plan :is(.fp-dot, .fp-room)')).toHaveCount(0)
    expect(asked).toEqual(['GET'])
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

  test('A08: opened again, Your places has a place made elsewhere since, and not one deleted there (#956)', async ({ page }) => {
    const server = await scanServer(page)
    await openHome(page, { projectId: 'home' })
    await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 15_000 })
    const open = page.locator('#start-screen .fp-place-switch')
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    const names = sheet.locator('.fp-place .fp-place-name')
    server.places = [HOME, place('cabin', 'Cabin', [])]
    await open.click()
    await expect(names).toHaveText(['Home', 'Cabin'], { timeout: 15_000 })
    await page.goBack()
    await expect(sheet).toBeHidden()

    // The place Home shows is deleted elsewhere: Home asks for one, and the list stays open on the one that is left.
    server.places = [place('cabin', 'Cabin', [])]
    await open.click()
    await expect(names).toHaveText(['Cabin'], { timeout: 15_000 })
    await expect(page.locator('#home-place-name')).toHaveText('Choose a place')
    await sheet.locator('.fp-place', { hasText: 'Cabin' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.locator('#home-place-name')).toHaveText('Cabin')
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

  test('with no place kept, Home opens the one place there is', async ({ page }) => {
    await scanServer(page, { places: [place('proj-default', 'Unassigned', []), HOME] })
    await openHome(page)
    await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 15_000 })
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    // Kept, so a place made later doesn't take it away.
    expect(await page.evaluate((key) => localStorage.getItem(key), PLACE_SELECTION_SESSION_KEY)).toBe(JSON.stringify({ projectId: 'home' }))
  })

  test('with no place kept and several to open, Home asks for one, or opens the one this phone last scanned in', async ({ page }) => {
    await scanServer(page)
    await page.goto('/?mock=xr8')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose a place', { timeout: 30_000 })
    await expect(page.locator('#home-place-meta')).toBeHidden()
    await expect(page.locator('#home-plan')).toBeHidden()
    await page.getByRole('button', { name: 'Choose a place' }).click()
    const sheet = page.getByRole('dialog', { name: 'Your places' })
    // No Home of a first save among them: there are places to open.
    await expect(sheet.locator('.fp-place .fp-place-name')).toHaveText(['Home', 'Workshop'])
    await expect(sheet.locator('.fp-place[aria-current]')).toHaveCount(0)

    // The scans an earlier version kept on this phone, which kept the place for the tab alone.
    await page.evaluate(async (name) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const write = db.transaction('scans', 'readwrite')
      const row = { name: 'scan', status: 'ready', sessionId: 'sess' }
      write.objectStore('scans').put({ ...row, scanId: 'k1', projectId: 'home', capturedAt: 1 })
      write.objectStore('scans').put({ ...row, scanId: 'k2', projectId: 'workshop', capturedAt: 2 })
      await new Promise<void>((resolve) => { write.oncomplete = () => resolve() })
      db.close()
    }, PROJECTS_DB_NAME)
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workshop', { timeout: 30_000 })
    await expect(page.locator('#home-place-meta')).toHaveText('1 room. 40 things.', { timeout: 15_000 })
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
      const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`), animations: 'disabled' })
      await scanServer(page, { places: [place('empty', 'Home', [])], worlds: {} })
      await openHome(page)
      await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
      await shot('a06')
      const background = await page.locator('#start-screen').evaluate((element) => getComputedStyle(element).backgroundColor)
      expect(background, 'Home is on the theme\'s ground').toBe(theme === 'dark' ? 'rgb(4, 22, 32)' : 'rgb(243, 250, 247)')


      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await scanServer(page, { older: ['old-1', 'old-2', 'old-3'], models: PLACE_MODELS, inventories: { home: HOME_INVENTORY } })
      await openHome(page, { projectId: 'home' })
      await expect(page.locator('#home-plan').getByRole('img')).toBeVisible({ timeout: 15_000 })
      await shot('a07')
      await page.getByRole('button', { name: 'Home' }).first().click()
      await expect(page.getByRole('dialog', { name: 'Your places' }).locator('.fp-place-meta').nth(1)).toHaveText('1 room. 40 things.', { timeout: 15_000 })
      await expect(page.locator('.fp-place-plan svg.fp-footprint-svg')).toHaveCount(2, { timeout: 15_000 })
      await shot('a08')
    })
  })
}
