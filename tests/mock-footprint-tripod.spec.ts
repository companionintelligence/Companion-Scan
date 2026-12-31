/**
 * Tripod (wave 29's 0014, the design's A27 to A27f) at 411 x 960: Home's Tripod opens its page, three spots are turned
 * with Chromium's fake camera, one distance is typed, and the photos go to `/ingest-photos` with the room, the place,
 * their spots and the distance. Discard, Continue later with Home's Carry on after a reload, a server that refuses, one
 * that doesn't answer and one that can't build from a tripod.
 *
 * The Scan server is routed in the page, as tests/mock-footprint-room.spec.ts routes it. Set SHOTS to a folder to save a
 * picture of each step.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { ROOM_COPY } from '../src/ui/fp/room-copy'
import { TRIPOD_COPY, unsavedScan } from '../src/ui/fp/tripod-copy'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  // As the design draws it. The page follows the phone's setting.
  colorScheme: 'dark',
})

const SHOTS = process.env.SHOTS
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' })
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

interface Place {
  projectId: string
  name: string
  floors: unknown[]
  areas: { areaId: string, name: string, kind: string }[]
  createdAt: number
  updatedAt: number
  revision: number
}

interface ServerState {
  places: Place[]
  /** What `/ingest-photos` answers next, and the bodies it was sent. */
  answer: (route: Route) => Promise<void>
  bodies: string[]
  /** The scans and jobs of Home: a capture that was taken is filed with its job before the 202, as the server does. */
  scans: Record<string, unknown>[]
  jobs: Record<string, unknown>[]
}

const scan = (scanId: string, areaId: string | null, detectionCount: number | null, status = 'ready') => ({
  scanId, filename: `${scanId}.glb`, areaId, capturedAt: new Date(Date.now() - 3_600_000).toISOString(), status,
  calibrationStatus: detectionCount === null ? 'uncalibrated' : 'verified', localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount,
})

async function scanServer(page: Page, options: { tripods?: boolean } = {}): Promise<ServerState> {
  await page.route('**/authenticate/whoami', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: false } }))
  const state: ServerState = {
    places: [
      { projectId: 'home', name: 'Home', floors: [], areas: [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' }], createdAt: 1, updatedAt: 1, revision: 1 },
      { projectId: 'work', name: 'Workshop', floors: [], areas: [], createdAt: 1, updatedAt: 1, revision: 1 },
    ],
    answer: (route) => taken(state)(route),
    bodies: [],
    scans: [scan('s-kitchen', 'kitchen', 13)],
    jobs: [],
  }
  await page.route('**/projects', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: state.places }) : route.fallback()))
  await page.route(/\/projects\/[^/]+$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!)
    const at = state.places.findIndex((place) => place.projectId === id)
    if (at < 0) return route.fallback()
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Place
      state.places[at] = { ...body, revision: state.places[at]!.revision + 1 }
      return route.fulfill({ json: state.places[at] })
    }
    return route.request().method() === 'GET' ? route.fulfill({ json: state.places[at] }) : route.fallback()
  })
  await page.route(/\/projects\/[^/]+\/world$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!)
    const home = id === 'home'
    return route.fulfill({ json: { scans: home ? state.scans : [], things: [], jobs: home ? state.jobs : [], editPatches: [], comments: [] } })
  })
  await page.route('**/worlds/default', (route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/*/inventory', (route) => route.fulfill({ json: [] }))
  await page.route('**/capabilities?versions=0', (route) => route.fulfill({
    json: { pipelines: [
      { id: 'capture-inference', status: 'ready' },
      { id: 'lingbot-map-reconstruct', status: 'ready' },
      { id: 'colmap-poses', status: options.tripods === false ? 'missing' : 'ready' },
    ] },
  }))
  await page.route('**/ingest-photos', async (route) => {
    state.bodies.push(route.request().postDataBuffer()?.toString('latin1') ?? '')
    await state.answer(route)
  })
  return state
}

/** One text field of a multipart body. */
function field(body: string, name: string): string | null {
  return new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(body)?.[1] ?? null
}

/** A 202, with the scan and its job filed first. */
const taken = (state: ServerState) => async (route: Route): Promise<void> => {
  const body = state.bodies.at(-1)!
  state.scans = [{
    ...scan('s-new', field(body, 'areaId'), null, 'processing'),
    source: 'station-dome',
    keyframeCount: body.split('name="files"').length - 1,
    ...(field(body, 'knownDistances') ? { measured: true } : {}),
  }, ...state.scans]
  state.jobs = [{ jobId: 'j1', worldId: 'w', type: 'colmap-poses', scanId: 's-new', status: 'processing', capabilities: [], createdAt: '', updatedAt: '' }]
  await route.fulfill({ status: 202, json: { sessionId: 'sess', scanId: 's-new', jobId: 'j1', frameCount: 6 } })
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
}

async function openTripod(page: Page): Promise<void> {
  await openHome(page)
  await page.locator('#home-way-tripod').click()
  await expect(page.locator('#tripod')).toBeVisible()
}

/** The preview is playing. Returns its box's height. */
async function aiming(page: Page): Promise<number> {
  const preview = page.locator('#tripod-preview')
  await expect.poll(() => preview.evaluate((el) => !(el as HTMLVideoElement).paused && (el as HTMLVideoElement).videoWidth > 0), { timeout: 15_000 }).toBe(true)
  return preview.evaluate((el) => Math.round(el.getBoundingClientRect().height))
}

/** Turns the spot the page is on: the fake camera's photos until there is one, then `extra` from the gallery, then Spot done. */
async function turn(page: Page, extra = 0): Promise<void> {
  await expect(page.locator('#tripod-say')).toHaveText(TRIPOD_COPY.turningHead)
  await expect(page.locator('#tripod-count')).toHaveText(/^[1-9]\d* photos? from this spot$/, { timeout: 15_000 })
  if (extra > 0) {
    const chooser = page.waitForEvent('filechooser')
    await page.locator('#tripod-gallery').click()
    await (await chooser).setFiles(Array.from({ length: extra }, (_, i) => ({ name: `g${i}.png`, mimeType: 'image/png', buffer: PIXEL })))
  }
  await page.locator('#tripod-spot-done').click()
}

async function threeSpots(page: Page, distance: string | null = null): Promise<void> {
  await page.locator('#tripod-start').click()
  await turn(page)
  await page.locator('#tripod-next').click()
  await turn(page)
  await expect(page.locator('#tripod-distance-sheet')).toBeVisible()
  if (distance === null) await page.locator('#tripod-skip-distance').click()
  else {
    await page.locator('#tripod-distance').fill(distance)
    await page.locator('#tripod-save-distance').click()
  }
  await expect(page.locator('#tripod-distance-sheet')).toBeHidden()
  await page.locator('#tripod-next').click()
  await turn(page)
  await expect(page.locator('#tripod-say')).toHaveText('3 spots ready to send')
}

test.describe('Tripod', () => {
  test.setTimeout(120_000)

  test('A27 to A27e2: three spots and a distance go to the room in its place, and its page opens', async ({ page }) => {
    const state = await scanServer(page)
    await openTripod(page)
    await expect(page.locator('#tripod-step')).toHaveText('Spot 1 of 5')
    await expect(page.locator('#tripod-steps > span')).toHaveCount(5)
    await expect(page.locator('#tripod-how')).toHaveAttribute('open', '')
    expect(await aiming(page), 'the preview takes the height the step leaves').toBeGreaterThanOrEqual(146)
    await expect(page.locator('#tripod-count'), 'and takes no photo').toHaveCount(0)
    await shot(page, 'a27b-ready')

    await page.locator('#tripod-start').click()
    await expect(page.locator('#tripod-count')).toHaveText(/^[1-9]\d* photos? from this spot$/, { timeout: 15_000 })
    expect(await aiming(page)).toBeGreaterThanOrEqual(146)
    await shot(page, 'a27-turning')
    const before = Number.parseInt(await page.locator('#tripod-count').innerText(), 10)
    const chooser = page.waitForEvent('filechooser')
    await page.locator('#tripod-gallery').click()
    await (await chooser).setFiles([1, 2, 3].map((n) => ({ name: `g${n}.png`, mimeType: 'image/png', buffer: PIXEL })))
    await expect.poll(async () => Number.parseInt(await page.locator('#tripod-count').innerText(), 10)).toBeGreaterThanOrEqual(before + 3)
    await page.locator('#tripod-spot-done').click()
    await expect(page.locator('#tripod-say')).toHaveText('Spot 1 done. Move the tripod.')
    await expect(page.locator('#tripod-before-send')).toHaveText('1 of 3 spots. 2 more before you can send.')

    await aiming(page)
    await shot(page, 'a27c2-move')

    // Start spot 2 starts its turn: the move step's preview aimed it.
    await page.locator('#tripod-next').click()
    await turn(page)
    const sheet = page.locator('#tripod-distance-sheet')
    await expect(sheet).toBeVisible()
    await expect(page.locator('#tripod-save-distance')).toHaveAttribute('aria-disabled', 'true')
    await shot(page, 'a27d1-distance')
    await page.locator('#tripod-distance').fill('2,4')
    await page.locator('#tripod-save-distance').click()
    await expect(page.locator('#tripod-distance-line')).toHaveText('Distance saved for scaling. Spot 1 to spot 2 is 2.40 m.')
    await expect(page.locator('#tripod-spots .fp-row')).toHaveCount(2)
    await shot(page, 'a27d2-measured')

    await page.locator('#tripod-next').click()
    await turn(page)
    await expect(page.locator('#tripod-say')).toHaveText('3 spots ready to send')
    await expect(page.locator('#tripod-step')).toHaveCount(0)
    await expect(page.locator('#tripod-place-name')).toHaveText('Home')
    await expect(page.locator('#tripod-send')).toHaveAttribute('aria-disabled', 'true')
    await page.locator('#tripod-room-name').fill('Living room')
    await expect(page.locator('#tripod-send')).not.toHaveAttribute('aria-disabled', 'true')
    await shot(page, 'a27e1-ready-to-send')

    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    state.answer = async (route) => {
      await held
      await taken(state)(route)
    }
    await page.locator('#tripod-send').click()
    await expect(page.locator('#tripod-sending')).toHaveText(/^Sending \d+ photos to localhost\. \d+ of \d+ MB$/)
    await shot(page, 'a27e2-sending')
    release()

    await expect(page.locator('#tripod')).toHaveCount(0)
    await expect(page.locator('#room-page-title')).toHaveText('Living room')
    await expect(page.locator('#room-page-news')).toHaveText("Building the room's shape on localhost.")
    await expect(page.locator('#room-page-no-things')).toContainText(ROOM_COPY.onlyNamedLive)
    await shot(page, 'a27-room-page')
    const body = state.bodies[0]!
    const areaId = state.places[0]!.areas.find((area) => area.name === 'Living room')?.areaId
    expect(areaId, 'the room was added to Home').toBeTruthy()
    expect(field(body, 'name')).toBe('Living room')
    expect(field(body, 'projectId')).toBe('home')
    expect(field(body, 'areaId')).toBe(areaId)
    const stations = JSON.parse(field(body, 'stations')!) as number[]
    expect(stations.length).toBe(body.split('name="files"').length - 1)
    expect(new Set(stations).size, 'photos from three spots').toBe(3)
    expect(JSON.stringify(JSON.parse(field(body, 'knownDistances')!))).toContain('2.4')
    // Nothing is kept once it is sent.
    await page.goBack()
    await expect(page.locator('#home-tripod-kept')).toBeHidden()
  })

  test('A27c3, A27d3 and A27f: Discard asks, Continue later keeps the spots and Carry on opens them after a reload', async ({ page }) => {
    await scanServer(page)
    await openTripod(page)
    await page.locator('#tripod-start').click()
    await turn(page, 2)
    await page.locator('#tripod-next').click()
    await turn(page)
    await page.locator('#tripod-skip-distance').click()
    await expect(page.locator('#tripod-distance-line')).toContainText(TRIPOD_COPY.skipped)
    await expect(page.locator('#tripod-add-distance')).toBeVisible()
    await shot(page, 'a27d3-skipped')

    await page.locator('#tripod-spots .fp-row').first().getByRole('button').click()
    const confirm = page.locator('dialog.fp-confirm')
    await expect(confirm.locator('.fp-sheet-title')).toHaveText('Discard spot 1?')
    await shot(page, 'a27c3-discard')
    await confirm.getByRole('button', { name: 'Keep it' }).click()
    await expect(page.locator('#tripod-spots .fp-row')).toHaveCount(2)

    // Back is Continue later.
    await page.goBack()
    await expect(page.locator('#tripod')).toHaveCount(0)
    await expect(page.locator('.fp-toast')).toContainText(TRIPOD_COPY.saved)
    await expect(page.locator('#home-tripod-kept .fp-row-title')).toHaveText('Tripod scan, 2 of 3 spots')
    await shot(page, 'a27f-carry-on')

    await openHome(page)
    await page.locator('#home-carry-on').click()
    await expect(page.locator('#tripod-say')).toHaveText('Spot 2 done. Move the tripod.')
    await expect(page.locator('#tripod-spots .fp-row')).toHaveCount(2)
    await page.locator('#tripod-next').click()
    await expect(page.locator('#tripod-step')).toHaveText('Spot 3 of 5')
  })

  test("a phone that can't store the photos: the page says so, leaving asks first and Home doesn't say Saved", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { fullPhone: boolean }
      w.fullPhone = true
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
        if (w.fullPhone && this.name === 'tripod') throw new DOMException('The phone is full', 'QuotaExceededError')
        return put.apply(this, args)
      }
    })
    await scanServer(page)
    await openTripod(page)
    await page.locator('#tripod-start').click()
    await turn(page)
    const line = page.locator('#tripod-unsaved')
    await expect(line).toHaveText(unsavedScan(false))
    await shot(page, 'tripod-not-stored')

    await page.goBack()
    const asks = page.locator('dialog.fp-confirm')
    await expect(asks.locator('.fp-sheet-title')).toHaveText(TRIPOD_COPY.leaveTitle)
    await shot(page, 'tripod-not-stored-leave')
    await asks.getByRole('button', { name: TRIPOD_COPY.stay }).click()
    await expect(asks).toHaveCount(0)
    await expect(line).toBeVisible()
    await page.locator('#tripod-later').click()
    await asks.getByRole('button', { name: TRIPOD_COPY.leave, exact: true }).click()
    await expect(page.locator('#tripod')).toHaveCount(0)
    await expect(page.getByText(TRIPOD_COPY.saved)).toHaveCount(0)
    await expect(page.locator('#home-tripod-kept')).toBeHidden()

    // Space again: the next write stores what is there, and leaving is Saved as before.
    await page.locator('#home-way-tripod').click()
    await page.locator('#tripod-start').click()
    await turn(page)
    await expect(line).toBeVisible()
    await page.evaluate(() => { (window as unknown as { fullPhone: boolean }).fullPhone = false })
    await page.locator('#tripod-later').click()
    await expect(page.locator('#tripod')).toHaveCount(0)
    await expect(page.locator('.fp-toast')).toContainText(TRIPOD_COPY.saved)
    await expect(page.locator('#home-tripod-kept .fp-row-title')).toHaveText('Tripod scan, 1 of 3 spots')
  })

  test('A27e3: no answer keeps the spots with Try again, and a refusal says to add a spot', async ({ page }) => {
    const state = await scanServer(page)
    await openTripod(page)
    await threeSpots(page)
    await page.locator('#tripod-room-name').fill('Kitchen')
    state.answer = (route) => route.fulfill({ status: 502, body: '<html>' })
    await page.locator('#tripod-send').click()
    const card = page.locator('#tripod-not-answering')
    await expect(card).toContainText("localhost isn't answering. Scans save on this phone and send when it's back.")
    await expect(page.locator('#tripod-details-text')).toBeHidden()
    await page.locator('#tripod-details').click()
    await expect(page.locator('#tripod-details-text')).toHaveText('HTTP 502')
    await shot(page, 'a27e3-not-answering')

    state.answer = (route) => route.fulfill({ status: 422, json: { error: 'Every photo came from one spot.' } })
    await page.locator('#tripod-try-again').click()
    await expect(page.locator('#tripod-refused')).toContainText("localhost couldn't build a room from these spots.")
    await expect(page.locator('#tripod-spots .fp-row')).toHaveCount(3)
    await shot(page, 'a27-refused')

    state.answer = taken(state)
    await page.locator('#tripod-send').click()
    await expect(page.locator('#room-page-title')).toHaveText('Kitchen')
    expect(state.bodies.map((body) => field(body, 'areaId')), 'the room Kitchen already is').toEqual(['kitchen', 'kitchen', 'kitchen'])
  })

  test("a server that can't build from a tripod says so, and Start turning is off", async ({ page }) => {
    await scanServer(page, { tripods: false })
    await openTripod(page)
    await expect(page.locator('#tripod-cant-build')).toHaveText("localhost can't build rooms from tripod photos yet.")
    await expect(page.locator('#tripod-start')).toHaveAttribute('aria-disabled', 'true')
    await shot(page, 'a27-cant-build')
  })
})

test('a kept Tripod draft survives sign-out but only its original account can resume it', async ({ page }) => {
  let user = 'user-a'
  const state = await scanServer(page)
  const places = state.places
  places[0]!.name = 'Room A Private'
  await page.route(/\/authenticate\/whoami(\?.*)?$/, route => route.fulfill(user ? { json: { sub: user } } : { status: 401, json: {} }))
  await page.route('**/authenticate/logout', route => {
    user = ''
    state.places = []
    return route.fulfill({ json: {} })
  })
  await openTripod(page)
  await threeSpots(page)
  await page.locator('#tripod-room-name').fill('Local mock pantry')
  await page.goBack()
  await expect(page.locator('#tripod')).toHaveCount(0)
  await expect(page.locator('#home-carry-on')).toBeVisible()
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
  await page.locator('.fp-page.fp-settings').last().locator('.fp-row-title').getByText('Account', { exact: true }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect.poll(() => user).toBe('')
  await expect(page.locator('#home-carry-on')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled')
  await page.locator('#home-way-tripod').click()
  await expect(page.getByText(/Reconnect to your Scan server to open Tripod/)).toBeVisible()
  await expect(page.locator('#tripod')).toHaveCount(0)

  user = 'user-b'
  await page.reload()
  await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled')
  await expect(page.locator('#home-carry-on')).toHaveCount(0)
  await page.locator('#home-way-tripod').click()
  await expect(page.locator('#tripod-start')).toBeVisible()
  await expect(page.locator('#tripod-room-name')).toHaveCount(0)
  await expect(page.locator('#tripod')).not.toContainText('Room A Private')
  await shot(page, 'tripod-other-account')

  state.places = places
  user = 'user-a'
  await page.reload()
  await page.locator('#home-carry-on').click()
  await expect(page.locator('#tripod-room-name')).toHaveValue('Local mock pantry')
  await expect(page.locator('#tripod-spots .fp-row')).toHaveCount(3)
  await shot(page, 'tripod-owner-returned')

  // A stale open tab must never send the private room or photos to a new account.
  user = 'user-b'
  await page.locator('#tripod-send').click()
  await expect(page.locator('#tripod')).toHaveCount(0)
  await expect(page.getByText(/Sign in with the original account to resume/)).toBeVisible()
  expect(state.bodies).toHaveLength(0)
})
