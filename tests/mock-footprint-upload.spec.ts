/**
 * Video and Photos (wave 29's 0014, the design's A28, A28b, A28c and A18b) at 411 x 960: Home's Video and Photos open their
 * page, what is chosen or filmed goes to `/ingest-video` or `/ingest-photos` with its room and place and the room's page
 * opens with its photo in place of a plan. Cancel, offline, a video that is too big, a server that can't build and a page
 * that isn't secure, where there are no places to save into.
 *
 * The Scan server is routed in the page, as tests/mock-footprint-tripod.spec.ts routes it. Film now uses Chromium's fake
 * camera. Set SHOTS to a folder to save a picture of each step.
 */
import { test, expect, type FileChooser, type Page, type Route } from '@playwright/test'
import { ROOM_COPY } from '../src/ui/fp/room-copy'
import { PLACE_ACCESS_ENDED } from '../src/shared/place-access'
import { FILM_COPY, UPLOAD_COPY, UPLOAD_KIND_COPY } from '../src/ui/fp/upload-copy'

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
const VIDEO = { name: 'living-room.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(3_000_000, 1) }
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
  /** What the ingest routes answer and the bodies they were sent. */
  answer: (route: Route) => Promise<void>
  bodies: { route: string, text: string }[]
  scans: Record<string, unknown>[]
  jobs: Record<string, unknown>[]
}

/** One text field of a multipart body. */
function field(body: string, name: string): string | null {
  return new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(body)?.[1] ?? null
}

/** A 202, with the scan and its job filed first, as the server files them. */
const taken = (state: ServerState, droppedBlurry = 0) => async (route: Route): Promise<void> => {
  const sent = state.bodies.at(-1)!
  const files = sent.text.split('name="files"').length - 1
  state.scans = [{
    scanId: 's-new', filename: 'sess.glb', areaId: field(sent.text, 'areaId'), capturedAt: new Date().toISOString(), status: 'processing',
    localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount: null,
    source: sent.route === '/ingest-video' ? 'video-ingest' : 'photo-ingest',
    keyframeCount: sent.route === '/ingest-video' ? 48 : files - droppedBlurry,
    ...(droppedBlurry ? { droppedBlurry } : {}),
  }, ...state.scans]
  state.jobs = [{ jobId: 'j1', worldId: 'w', type: 'lingbot-map-reconstruct', scanId: 's-new', status: 'processing', capabilities: [], createdAt: '', updatedAt: '' }]
  await route.fulfill({ status: 202, json: { sessionId: 'sess', scanId: 's-new', jobId: 'j1', frameCount: files || 48, droppedBlurry } })
}

async function scanServer(page: Page, options: { builds?: boolean } = {}): Promise<ServerState> {
  const state: ServerState = {
    places: [
      { projectId: 'home', name: 'Home', floors: [], areas: [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' }], createdAt: 1, updatedAt: 1, revision: 1 },
      { projectId: 'work', name: 'Workshop', floors: [], areas: [], createdAt: 1, updatedAt: 1, revision: 1 },
    ],
    answer: (route) => taken(state)(route),
    bodies: [],
    scans: [{ scanId: 's-kitchen', filename: 's-kitchen.glb', areaId: 'kitchen', capturedAt: new Date(Date.now() - 3_600_000).toISOString(), status: 'ready', calibrationStatus: 'verified', localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount: 13 }],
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
    const home = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!) === 'home'
    return route.fulfill({ json: { scans: home ? state.scans : [], things: [], jobs: home ? state.jobs : [], editPatches: [], comments: [] } })
  })
  await page.route('**/worlds/default', (route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/*/inventory', (route) => route.fulfill({ json: [] }))
  await page.route('**/worlds/*/frames/**', (route) => route.fulfill({ json: { frames: [{ frameId: 'f0', rgbUrl: '/sessions/sess/keyframes/kf-00000.jpg' }] } }))
  await page.route('**/sessions/sess/keyframes/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  await page.route('**/capabilities?versions=0', (route) => route.fulfill({
    json: { pipelines: [
      { id: 'capture-inference', status: 'ready' },
      { id: 'lingbot-map-reconstruct', status: options.builds === false ? 'missing' : 'ready' },
    ] },
  }))
  for (const path of ['/ingest-video', '/ingest-photos']) {
    await page.route(`**${path}`, async (route) => {
      state.bodies.push({ route: path, text: route.request().postDataBuffer()?.toString('latin1') ?? '' })
      await state.answer(route)
    })
  }
  return state
}

async function openWay(page: Page, way: 'video' | 'photos'): Promise<void> {
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.locator(`#home-way-${way}`).click()
  await expect(page.locator('#upload')).toBeVisible()
}

async function choose(page: Page, files: Parameters<FileChooser['setFiles']>[0], button = '#upload-choose'): Promise<void> {
  const chooser = page.waitForEvent('filechooser')
  await page.locator(button).click()
  await (await chooser).setFiles(files)
}

async function nameRoom(page: Page, name: string): Promise<void> {
  await page.locator('#upload-change-saves').click()
  await page.locator('#upload-room-name').fill(name)
  await page.locator('#upload-saves-done').click()
  await expect(page.locator('#upload-saves-sheet')).toBeHidden()
}

test.describe('Video and Photos', () => {
  test.setTimeout(120_000)

  test('A28 to A18b: a video goes to its room in its place and the room opens with its photo and no size', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    const state = await scanServer(page)
    await openWay(page, 'video')
    await expect(page.locator('#upload-title')).toHaveText('Video')
    await expect(page.locator('#upload-gives li')).toHaveCount(3)
    await expect(page.locator('#upload-send')).toHaveCount(0)
    await shot(page, 'a28-video')

    // The picker closed with nothing: the page stays and says so.
    const chooser = page.waitForEvent('filechooser')
    await page.locator('#upload-choose').click()
    await (await chooser).element().dispatchEvent('cancel')
    await expect(page.locator('#upload-none')).toHaveText('No video chosen.')
    await shot(page, 'a28-none')

    await choose(page, VIDEO)
    await expect(page.locator('#upload-chosen .fp-row-title')).toHaveText('living-room.mp4')
    await expect(page.locator('#upload-chosen .fp-row-meta')).toHaveText('3 MB.')

    // No room is named: Send asks for it, with the rooms the place has no scan of as chips.
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-saves-sheet')).toBeVisible()
    await page.locator('#upload-room-name').fill('Living room')
    await shot(page, 'a28-saves-as')
    let go: () => void = () => {}
    const held = new Promise<void>((resolve) => { go = resolve })
    state.answer = async (route) => {
      await held
      await taken(state)(route)
    }
    await page.locator('#upload-saves-done').click()
    await expect(page.locator('#upload-sending')).toHaveText(/^Sending to \S+\. \d of 3 MB$/)
    await expect(page.locator('#upload-cancel')).toBeVisible()
    await shot(page, 'a28c-sending')
    go()

    await expect(page.locator('#room-page')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#upload')).toHaveCount(0)
    const living = state.places[0]!.areas.find((area) => area.name === 'Living room')!
    const body = state.bodies[0]!
    expect([body.route, field(body.text, 'name'), field(body.text, 'projectId'), field(body.text, 'areaId')]).toEqual(['/ingest-video', 'Living room', 'home', living.areaId])
    expect(body.text).toContain('name="video"; filename="living-room.mp4"')

    await expect(page.locator('#room-page-news')).toHaveText(/^Building the room's shape on \S+\.$/)
    await expect(page.locator('#room-page-shape-only')).toHaveText(ROOM_COPY.shapeOnly)
    await expect(page.locator('#room-page-photo img')).toBeVisible()
    await expect(page.locator('#room-page-plan')).toHaveCount(0)
    await expect(page.locator('#room-page-look')).toHaveCount(0)
    await expect(page.locator('#room-page-no-things')).toContainText(ROOM_COPY.onlyNamedLive)
    await expect(page.locator('#room-page-scans .fp-row-meta')).toHaveText(['From a video.'])
    await expect(page.locator('#room-page .fp-pinned #room-page-scan-again')).toBeVisible()
    await page.mouse.move(0, 0)
    await shot(page, 'a18b-room')
    expect(errors).toEqual([])
  })

  test('A28: Photos takes many and its room says how many it came from and how many were blurry', async ({ page }) => {
    const state = await scanServer(page)
    state.answer = taken(state, 3)
    await openWay(page, 'photos')
    await expect(page.locator('#upload-intro')).toHaveText(UPLOAD_KIND_COPY.photos.intro)
    await expect(page.locator('#upload-film')).toHaveCount(0)
    await shot(page, 'a28-photos')
    await choose(page, Array.from({ length: 35 }, (_, i) => ({ name: `p${i}.png`, mimeType: 'image/png', buffer: PIXEL })))
    await expect(page.locator('#upload-chosen .fp-row-title')).toHaveText('35 photos chosen.')
    await nameRoom(page, 'Living room')
    await expect(page.locator('#upload-saves .fp-row-title')).toHaveText('Living room in Home')
    await shot(page, 'a28-photos-chosen')
    await page.locator('#upload-send').click()
    await expect(page.locator('#room-page')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#room-page-scans .fp-row-meta')).toHaveText(['From 32 photos.', '3 blurry photos skipped.'])
    expect(state.bodies[0]!.route).toBe('/ingest-photos')
  })

  test('A28b: Film now records with the phone\'s camera and Use this video makes it the one to send', async ({ page }) => {
    const state = await scanServer(page)
    await openWay(page, 'video')
    await nameRoom(page, 'Living room')
    await page.locator('#upload-film').click()
    await expect(page.locator('#film-record')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 })
    await expect(page.locator('#film-hint')).toHaveText(FILM_COPY.hint)
    await expect.poll(() => page.locator('#film-preview').evaluate((el) => (el as HTMLVideoElement).videoWidth)).toBeGreaterThan(0)
    await shot(page, 'a28b-ready')
    await page.locator('#film-record').click()
    await expect(page.locator('#film-timer')).toHaveText('0:02', { timeout: 10_000 })
    await shot(page, 'a28b-recording')
    await page.locator('#film-record').click()
    await expect(page.locator('#film-filmed')).toBeVisible()
    await expect.poll(() => page.locator('#film-filmed').evaluate((el) => (el as HTMLVideoElement).videoWidth)).toBeGreaterThan(0)
    await shot(page, 'a28b-filmed')
    await page.locator('#film-use').click()
    await expect(page.locator('#film')).toHaveCount(0)
    await expect(page.locator('#upload-chosen .fp-row-title')).toHaveText(/^living-room\.(webm|mp4)$/)
    await expect(page.locator('#upload-chosen .fp-row-meta')).toHaveText(/^[23] s\. \d+(\.\d+)? MB\.$/)
    await shot(page, 'a28-filmed-chosen')
    // It is nowhere but here, so leaving asks.
    await page.locator('#upload .fp-bar-btn.is-back').click()
    await expect(page.getByText(UPLOAD_COPY.discardTitle)).toBeVisible()
    await page.getByRole('button', { name: UPLOAD_COPY.keep }).click()
    await page.locator('#upload-send').click()
    await expect(page.locator('#room-page')).toBeVisible({ timeout: 20_000 })
    expect(state.bodies[0]!.text).toMatch(/name="video"; filename="living-room\.(webm|mp4)"/)
  })

  test('A28b: a recording that ends by itself is shown with a line that says so, and can be used', async ({ page }) => {
    await scanServer(page)
    await openWay(page, 'video')
    await nameRoom(page, 'Living room')
    await page.locator('#upload-film').click()
    await expect(page.locator('#film-record')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 })
    await page.locator('#film-record').click()
    await expect(page.locator('#film-timer')).toHaveText('0:02', { timeout: 10_000 })
    // The camera goes away under the recorder, as when the phone takes it from an app that has been away.
    await page.locator('#film-preview').evaluate((el) => {
      for (const track of ((el as HTMLVideoElement).srcObject as MediaStream).getTracks()) track.stop()
    })
    await expect(page.locator('#film-cut')).toHaveText(FILM_COPY.cut)
    await expect.poll(() => page.locator('#film-filmed').evaluate((el) => (el as HTMLVideoElement).videoWidth)).toBeGreaterThan(0)
    await shot(page, 'a28b-stopped-by-itself')
    await page.locator('#film-use').click()
    await expect(page.locator('#upload-chosen .fp-row-meta')).toHaveText(/^[2-9] s\. \d+(\.\d+)? MB\.$/)
  })

  test('A28c: Cancel stops the send with nothing kept and Back while it sends is Cancel too', async ({ page }) => {
    const state = await scanServer(page)
    state.answer = () => new Promise(() => {})
    await openWay(page, 'video')
    await choose(page, VIDEO)
    await nameRoom(page, 'Living room')
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-sending')).toBeVisible()
    await page.locator('#upload-cancel').click()
    await expect(page.locator('#upload-send')).toBeVisible()
    await expect(page.locator('#upload-chosen .fp-row-title')).toHaveText('living-room.mp4')
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-sending')).toBeVisible()
    await page.goBack()
    await expect(page.locator('#upload-send')).toBeVisible()
    await page.goBack()
    await expect(page.locator('#upload')).toHaveCount(0)
    await expect(page.locator('#home-place-meta')).toBeVisible()
  })

  test('an offline video cannot follow the next account when connectivity returns', async ({ page, context }) => {
    const state = await scanServer(page)
    await openWay(page, 'video')
    await choose(page, VIDEO)
    await nameRoom(page, 'Kitchen')
    await context.setOffline(true)
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-waiting')).toBeVisible()
    await page.evaluate((event) => window.dispatchEvent(new Event(event)), PLACE_ACCESS_ENDED)
    await expect(page.locator('#upload')).toHaveCount(0)
    await context.setOffline(false)
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true)
    expect(state.bodies).toHaveLength(0)
  })

  test('offline it waits and it sends by itself once the phone is back online', async ({ page, context }) => {
    const state = await scanServer(page)
    await openWay(page, 'video')
    await choose(page, VIDEO)
    await nameRoom(page, 'Kitchen')
    await context.setOffline(true)
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-waiting')).toHaveText(UPLOAD_COPY.waiting)
    await shot(page, 'a28-waiting')
    expect(state.bodies).toHaveLength(0)
    await context.setOffline(false)
    await expect(page.locator('#room-page')).toBeVisible({ timeout: 20_000 })
    expect(state.bodies).toHaveLength(1)
    // The kitchen has a walk, so it keeps its plan.
    await expect(page.locator('#room-page-plan')).toBeVisible()
    await expect(page.locator('#room-page-shape-only')).toHaveCount(0)
  })

  test('a video that is too big says so; a server that stops answering can be tried again', async ({ page }) => {
    const state = await scanServer(page)
    state.answer = (route) => route.fulfill({ status: 413, json: { error: 'too big', maxBytes: 1_500_000_000 } })
    await openWay(page, 'video')
    await choose(page, VIDEO)
    await nameRoom(page, 'Living room')
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-too-big')).toHaveText(/^This video is bigger than \S+ takes\. Choose a shorter one or trim it first\.$/)
    await expect(page.locator('#upload-send')).toHaveCount(0)
    await shot(page, 'a28-too-big')

    state.answer = (route) => route.fulfill({ status: 502, body: 'Bad Gateway' })
    const chooser = page.waitForEvent('filechooser')
    await page.locator('#upload-change-chosen').click()
    const film = page.getByRole('menuitem', { name: 'Choose a video' })
    await film.click()
    await (await chooser).setFiles(VIDEO)
    await expect(page.locator('#upload-too-big')).toHaveCount(0)
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload-no-answer')).toContainText("isn't answering.")
    await shot(page, 'a28-no-answer')
    state.answer = taken(state)
    await page.locator('#upload-no-answer').getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('#room-page')).toBeVisible({ timeout: 20_000 })
  })

  test('a server that can\'t build from them says so and nothing can be chosen', async ({ page }) => {
    await scanServer(page, { builds: false })
    await openWay(page, 'photos')
    await expect(page.locator('#upload-cant-build')).toHaveText(/^\S+ can't build rooms from photos yet\.$/)
    await expect(page.locator('#upload-choose')).toHaveAttribute('aria-disabled', 'true')
    await expect(page.locator('#upload-gives')).toHaveCount(0)
    await shot(page, 'a28-cant-build')
  })

  test('on a page that isn\'t secure the places are never read: a video goes without one and Tripod opens too', async ({ page }) => {
    await page.route('**/authenticate/whoami', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: false } }))
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }))
    const state = await scanServer(page)
    await page.goto('/?mock=xr8')
    await page.locator('#home-way-video').click({ timeout: 30_000 })
    await expect(page.locator('#upload')).toBeVisible()
    await choose(page, VIDEO)
    await nameRoom(page, 'Living room')
    await page.locator('#upload-send').click()
    await expect(page.locator('#upload')).toHaveCount(0)
    await expect(page.getByText(/^Building the room's shape on \S+\.$/)).toBeVisible()
    expect([field(state.bodies[0]!.text, 'name'), field(state.bodies[0]!.text, 'projectId'), field(state.bodies[0]!.text, 'areaId')]).toEqual(['Living room', null, null])
    await page.locator('#home-way-tripod').click()
    await expect(page.locator('#tripod')).toBeVisible()
    await expect(page.locator('#tripod-start')).toBeVisible()
    expect(errors).toEqual([])
  })
})
