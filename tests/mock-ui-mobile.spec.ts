/**
 * The phone app's screens, photographed in the order a person meets them, into ../docs/ui-flow/mobile/, which
 * ../docs/ui-flow/README.md indexes: the first run, Home, the camera, Finish and saving, the Room page, Video, Settings
 * and the pages that say why a walk can't start.
 *
 * They are a visual record, not assertions about how a screen should look: each wait names the screen its picture is
 * of, so a picture can't be blank or of something else. The screens' words and states are tested in the
 * mock-footprint-* specs. measurements.json holds what a picture can't state, which is whether New place fits a small
 * phone.
 *
 * The walk runs on the scripted 8th Wall mock (?mock=xr8). The place, its scans and the AI's answers are made up here,
 * so a picture never shows what another spec left on the shared mock server.
 *
 * Runs under the chromium-mock project and needs the Vite and API servers up (npm start):
 *   npx playwright test --project=chromium-mock mock-ui-mobile --workers=1
 * Set SCAN_SCREENSHOT_DIR=docs/ui-flow to update the gallery. UI_FLOW_SHOTS points to a mobile-only directory.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { uiFlowPath } from './support/pipeline-screenshot'
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLACE_SELECTION_SESSION_KEY } from '../src/shared/storage-keys'
import { openFinish, saveFrom } from './support/finish'
import { openYourPlaces, pressWay } from './support/home'
import { openScanMore } from './support/scan-more'
import { startArScan } from './support/start-scan'

// Ordinary test runs keep their output under Playwright. Both explicit gallery overrides remain supported.
function mobilePath(filename: string): string {
  const directory = process.env['UI_FLOW_SHOTS']?.trim()
  return directory ? join(directory, filename) : uiFlowPath('mobile', filename)
}

const measurements: Record<string, unknown> = {}

// iPhone 15's metrics on the chromium-mock browser. Two device pixels each keeps the pictures a reasonable size.
const PHONE = {
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
} as const

// The service worker would take /upload-scan before the answers below do.
test.use({ ...PHONE, serviceWorkers: 'block' })

const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(400)
  await page.screenshot({ path: mobilePath(`${name}.png`), animations: 'disabled' })
}

// ── The made-up home ─────────────────────────────────────────────────────────────────────────────────────────────

const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const HOUR = 60 * 60_000

function placeOf(projectId: string, name: string, rooms: readonly string[]) {
  return {
    projectId,
    name,
    placeType: 'building',
    placeKind: 'home',
    parentProjectId: null,
    floors: [{ floorId: `${projectId}-floor`, name: 'Ground Floor', level: 0, rooms: [] }],
    areas: [
      { areaId: `${projectId}-site`, name, kind: 'site', parentAreaId: null },
      ...rooms.map((room) => ({ areaId: room.toLowerCase().replace(' ', '-'), name: room, kind: 'room', parentAreaId: `${projectId}-site` })),
    ],
    createdAt: 1,
    updatedAt: 1,
  }
}

const scanOf = (areaId: string, hoursAgo: number, detectionCount: number, calibrationStatus = 'verified') => ({
  scanId: `s-${areaId}`,
  sessionId: `sess-${areaId}`,
  filename: `s-${areaId}.glb`,
  areaId,
  capturedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  calibrationStatus,
  localToWorld: MATRIX,
  calibratedLocalToWorld: MATRIX,
  detectionCount,
})

const THINGS: Record<string, readonly (readonly [label: string, description: string])[]> = {
  'living-room': [
    ['TV', 'Wall-mounted, black'], ['Desk', 'Wood, with a monitor'], ['Cabinet', 'Dark wood, with drawers'],
    ['Lamp', 'Floor lamp, white shade'], ['Rug', 'Grey wool'], ['Sofa', 'Orange, two seats'],
  ],
  kitchen: [['Fridge', 'White, two doors'], ['Kettle', 'Steel'], ['Table', 'Round, oak'], ['Stool', 'Oak']],
}

/** The place's things as the server's inventory lists them. They are what Home and the Room page count. */
const thingsOf = (room: string, things: readonly (readonly [label: string, description: string])[]) => things.map(([label, description]) => ({
  id: `s-${room}:${label}:lod`,
  thingId: null,
  label,
  labelSource: 'scan',
  description,
  confidence: 0.92,
  position: { x: 0, y: 0, z: 0 },
  scanId: `s-${room}`,
  scanIds: [`s-${room}`],
  photos: [],
}))

const INVENTORY = Object.entries(THINGS).flatMap(([room, things]) => thingsOf(room, things))

interface HomeOptions {
  /** What POST /upload-scan answers. */
  upload?: 'taken' | 'refused'
  /** No place at all: the first time. */
  empty?: boolean
}

/** The Scan server a home with two rooms lives on. */
async function homeServer(page: Page, options: HomeOptions = {}): Promise<void> {
  let places = options.empty ? [] : [placeOf('home', 'Home', ['Living room', 'Kitchen']), placeOf('workshop', 'Workshop', [])]
  const scans = [scanOf('living-room', 1, 6), scanOf('kitchen', 120, 4, 'uncalibrated')]
  const world = (id: string) => (id === 'home' && !options.empty
    ? { scans, things: [], jobs: [], editPatches: [], comments: [] }
    : { scans: [], things: [], jobs: [], editPatches: [], comments: [] })
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: places }) : route.fallback()))
  await page.route(/\/projects\/[^/?]+$/, (route: Route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!
    if (route.request().method() === 'PUT') {
      const saved = { ...(route.request().postDataJSON() as ReturnType<typeof placeOf>), updatedAt: 2 }
      places = places.map((one) => (one.projectId === id ? saved : one))
      return route.fulfill({ json: saved })
    }
    const found = places.find((one) => one.projectId === id)
    return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: {} })
  })
  await page.route(/\/projects\/[^/]+\/world$/, (route: Route) => route.fulfill({ json: world(new URL(route.request().url()).pathname.split('/')[2]!) }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  const inventory = [...INVENTORY]
  await page.route('**/worlds/*/inventory', (route: Route) => route.fulfill({ json: { rows: inventory } }))
  // Without a stage to build rooms with, Video takes no video.
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({
    json: { pipelines: ['capture-inference', 'lingbot-map-reconstruct', 'splat-train', 'floor-plan'].map((id) => ({ id, status: 'ready' })) },
  }))
  // Each box is over something the mock's camera shows, since a box over nothing is never placed in the room.
  await page.route('**/infer', (route: Route) => route.fulfill({
    json: [
      { label: 'sofa', bbox: [0.32, 0.34, 0.62, 0.74], confidence: 0.93, description: 'Orange, two seats' },
      { label: 'table', bbox: [0.18, 0.46, 0.86, 0.88], confidence: 0.88, description: 'Dark wood' },
    ],
  }))
  await page.route('**/upload-scan', (route: Route) => {
    if (options.upload === 'refused') return route.fulfill({ status: 500, json: { error: 'disk full' } })
    // The server lists a scan as soon as it answers, in the room the walk added to the place.
    const added = places[0]!.areas.find((area) => area.kind === 'room' && !scans.some((s) => s.areaId === area.areaId))
    if (added) {
      scans.push({ ...scanOf('office', 0, 2, 'uncalibrated'), areaId: added.areaId })
      inventory.push(...thingsOf('office', [['Desk', 'Wood, with a drawer'], ['Monitor', 'Black, on a stand']]))
    }
    return route.fulfill({ json: { filename: 's-office.glb' } })
  })
  await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ projectId: 'home' })), PLACE_SELECTION_SESSION_KEY)
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
}

/**
 * A walk as the app has it: photos taken as you walk, with no shutter. A place with marks asks to line up first, which
 * these pictures go past.
 */
async function walk(page: Page, options: HomeOptions = {}): Promise<void> {
  await homeServer(page, options)
  await startArScan(page, { autoCapture: true })
  await page.locator('#project-calibration-skip').click({ timeout: 30_000 })
  await expect(page.locator('#project-calibration')).toHaveCount(0)
}

/** Puts things in front of the camera at once, through the dev build's hook, so a picture doesn't wait on photos. */
async function placeThings(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __playwright_hooks: { placeThings(things: unknown[]): Promise<boolean> } }).__playwright_hooks.placeThings([
    { label: 'desk', x: -0.6, y: 0.8, z: -8, description: 'Wood, with a drawer' },
    { label: 'monitor', x: 0.6, y: 1.2, z: -8, description: 'Black, on a stand' },
  ]))
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', /^Things, [1-9]/)
}

// ── The pictures ─────────────────────────────────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' })

test.describe('the phone\'s screens in order', () => {
  test.setTimeout(150_000)

  test('the first run', async ({ page }) => {
    await homeServer(page, { empty: true })
    await page.goto('/?mock=xr8&firstrun=welcome')
    await expect(page.locator('.fp-page.fp-welcome')).toBeVisible({ timeout: 30_000 })
    await shot(page, '01-welcome')
    await page.goto('/?mock=xr8&firstrun=1')
    await expect(page.locator('.fp-page.fp-first-room')).toBeVisible({ timeout: 30_000 })
    await shot(page, '02-your-first-room')
  })

  test('Home, empty', async ({ page }) => {
    await homeServer(page, { empty: true })
    await openHome(page)
    await shot(page, '03-home-empty')
  })

  test('Home with rooms, Places and New place', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await expect(page.locator('#home-place-meta')).toHaveText('2 rooms. 10 things.')
    await shot(page, '04-home')
    await openYourPlaces(page)
    await shot(page, '05-your-places')
    await page.click('#places-new')
    await expect(page.locator('.fp-new-place')).toBeVisible()
    await shot(page, '06-new-place')
    measurements['newPlace@393x852'] = await measureNewPlace(page)
  })

  test('the camera, Things and More', async ({ page }) => {
    await walk(page)
    await expect(page.locator('#camera-hud .fp-coach')).toBeVisible()
    await expect(page.locator('#capture-btn'), 'a shutter is for a tester who turned automatic photos off').toBeHidden()
    await shot(page, '07-camera-first-seconds')
    await placeThings(page)
    await shot(page, '08-camera-walking')
    await page.locator('#things-btn').click()
    await expect(page.locator('dialog.fp-things-sheet[open] .fp-row').first()).toBeVisible()
    await shot(page, '09-things')
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.fp-things-sheet')).toHaveCount(0)
    await openScanMore(page)
    await shot(page, '10-more')
  })

  test('Back during a walk asks first', async ({ page }) => {
    await walk(page)
    await page.goBack()
    await expect(page.locator('dialog.fp-leave-sheet[open]')).toBeVisible()
    await shot(page, '11-leave-this-scan')
  })

  test('Finish, then the room it was saved into', async ({ page }) => {
    await walk(page)
    await placeThings(page)
    const sheet = await openFinish(page)
    await expect(sheet.getByLabel('Room name')).toHaveValue('Office')
    await shot(page, '12-finish')
    await saveFrom(sheet)
    await expect(page.locator('#room-page-title')).toHaveText('Office', { timeout: 60_000 })
    await expect(page.locator('.fp-toast').last()).toContainText('Office saved')
    await shot(page, '13-saved')
  })

  test('Finish with no connection', async ({ page }) => {
    await walk(page)
    await placeThings(page)
    const sheet = await openFinish(page)
    await page.context().setOffline(true)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this phone', { timeout: 60_000 })
    await shot(page, '14-saved-on-this-phone')
    await page.context().setOffline(false)
  })

  test('Finish with a server that refuses the scan', async ({ page }) => {
    await walk(page, { upload: 'refused' })
    await placeThings(page)
    const sheet = await openFinish(page)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('localhost didn\'t take the scan', { timeout: 60_000 })
    await shot(page, '15-server-refused')
  })

  test('the Room page', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await page.locator('#home-rooms .fp-row', { hasText: 'Living room' }).first().click()
    await expect(page.locator('#room-page-things')).toBeVisible({ timeout: 15_000 })
    await shot(page, '16-room-page')
  })

  test('Video with a video chosen', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await pressWay(page, 'video')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 20_000 }), page.locator('#upload-choose').click()])
    await chooser.setFiles({ name: 'walkthrough.mp4', mimeType: 'video/mp4', buffer: Buffer.from('FAKE-VIDEO-BYTES') })
    await page.locator('#upload-change-saves').click()
    await page.locator('#upload-room-name').fill('Living room')
    await page.locator('#upload-saves-done').click()
    await expect(page.locator('#upload-send')).toBeVisible()
    await shot(page, '17-video')
  })

  test('Settings', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
    await expect(page.locator('.fp-settings .fp-set-server .fp-pill')).toBeVisible()
    await shot(page, '18-settings')
  })

  test('motion access refused', async ({ page }) => {
    await homeServer(page)
    // This project allows motion (tests/support/walk-permissions.ts), so the refusal is put in here.
    await page.addInitScript(() => {
      const refuse = () => Promise.resolve('denied')
      Object.assign(DeviceOrientationEvent, { requestPermission: refuse })
      Object.assign(DeviceMotionEvent, { requestPermission: refuse })
    })
    await startArScan(page, { waitForPoints: false })
    await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'motion', { timeout: 20_000 })
    await shot(page, '19-motion-off')
  })
})

/** Does New place (A08) fit the phone it is on? Someone reported that the old form didn't. */
async function measureNewPlace(page: Page): Promise<unknown> {
  return await page.evaluate(() => {
    const sheet = document.querySelector('.fp-new-place')
    const save = document.getElementById('new-place-save')
    if (!sheet || !save) return null
    const box = sheet.getBoundingClientRect()
    const button = save.getBoundingClientRect()
    return {
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      sheetHeight: Math.round(box.height),
      sheetTop: Math.round(box.top),
      saveButtonBottom: Math.round(button.bottom),
      saveButtonBelowFold: button.bottom > window.innerHeight,
    }
  })
}

/** iPhone SE's metrics: the smallest phone still about and the shape of the one New place was said not to fit. */
test.describe('New place on a small phone', () => {
  test.setTimeout(120_000)
  test.use({ viewport: { width: 375, height: 667 } })

  test.afterAll(async () => {
    const file = mobilePath('measurements.json')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(measurements, null, 2) + '\n')
  })

  test('New place at 375x667 and with the keyboard up', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await openYourPlaces(page)
    await page.click('#places-new')
    await expect(page.locator('.fp-new-place')).toBeVisible()
    await shot(page, '20-new-place-small')
    measurements['newPlace@375x667'] = await measureNewPlace(page)

    // The state the form is filled in on a phone. iOS Safari's keyboard leaves about 340 px on an SE. Headless
    // Chromium has no keyboard, so the height is set directly.
    await page.locator('.fp-new-place .fp-input-el').focus()
    await page.setViewportSize({ width: 375, height: 340 })
    await shot(page, '21-new-place-keyboard')
    measurements['newPlace@375x340 (keyboard simulated)'] = await measureNewPlace(page)
  })
})

test.describe('tablet capture and rotation', () => {
  test.use({ viewport: { width: 1024, height: 1366 }, deviceScaleFactor: 1 })
  test.setTimeout(120_000)

  async function tabletShot(page: Page, name: string) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: uiFlowPath('tablet', name + '.png'), animations: 'disabled' })
  }

  test('the new Place form stays open and keeps its name when resized', async ({ page }) => {
    await homeServer(page)
    await openHome(page)
    await openYourPlaces(page)
    await page.locator('#places-new').tap()
    const form = page.locator('.fp-new-place')
    const input = form.locator('.fp-input-el')
    await input.fill('Studio')
    const save = page.locator('#new-place-save')
    await expect(save).toBeInViewport({ ratio: 1 })
    await tabletShot(page, '01-new-place')
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1366 })
      await expect(input).toHaveValue('Studio')
      await expect(save).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  })

  test('Finish keeps the room name and save action through rotation', async ({ page }) => {
    await walk(page)
    await placeThings(page)
    const finish = await openFinish(page)
    const room = finish.getByLabel('Room name')
    await room.fill('Study')
    const save = finish.getByRole('button', { name: 'Save room', exact: true })
    await expect(save).toBeInViewport({ ratio: 1 })
    await tabletShot(page, '02-finish')
    await page.setViewportSize({ width: 1366, height: 1024 })
    await expect(room).toHaveValue('Study')
    await expect(save).toBeInViewport({ ratio: 1 })
    await tabletShot(page, '03-finish-landscape')
    await saveFrom(finish)
    await expect(page.locator('#room-page-title')).toHaveText('Study', { timeout: 60_000 })
  })
})

test('live Ask chooses an approved Hub model for this walk without sending a question on open', async ({ page }) => {
  let catalogs = 0
  const sent: { modelId?: string }[] = []
  await page.route('**/capture/ask/models', route => {
    catalogs++
    return route.fulfill({ json: { defaultModel: 'local:4b', models: ['local:4b', 'chat:9b'] } })
  })
  await page.route('**/capture/ask', route => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ json: { answer: 'Try another angle.' } })
  })
  await walk(page)
  await page.getByRole('button', { name: 'Ask Companion' }).tap()
  const panel = page.getByRole('dialog', { name: 'Ask Companion' })
  expect(catalogs).toBe(0)
  await panel.locator('summary').filter({ hasText: 'AI model' }).tap({ timeout: 5000 })
  const model = panel.getByLabel('AI model for this conversation')
  await model.selectOption('chat:9b')
  expect(catalogs).toBe(1)
  expect(sent).toHaveLength(0)
  await shot(page, '22-live-model')
  const ask = async () => {
    await panel.getByRole('textbox', { name: 'Question' }).fill('How could I rearrange my room?')
    await panel.getByRole('button', { name: 'Send question' }).tap()
    await expect(panel.getByRole('log')).toContainText('Try another angle.')
  }
  await ask()
  expect(sent[0]?.modelId).toBe('chat:9b')
  await model.selectOption('')
  await ask()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).not.toHaveProperty('modelId')
  await model.selectOption('chat:9b')
  await panel.getByRole('button', { name: 'Clear conversation' }).tap()
  await expect(panel.locator('.sc-models summary')).toContainText('Server default')
  await expect(model).toBeHidden()
})

test('live Ask keeps the default when model access is denied or the catalog is malformed', async ({ page }) => {
  let catalogs = 0
  await page.route('**/capture/ask/models', route => {
    catalogs++
    return route.fulfill(catalogs === 1 ? { status: 401 } : {
      json: { defaultModel: 'cloud:remote', models: ['cloud:remote'] },
    })
  })
  await walk(page)
  await page.getByRole('button', { name: 'Ask Companion' }).tap()
  const picker = page.locator('.sc-models')
  const toggle = picker.locator('summary')
  await toggle.tap()
  await expect(picker).toContainText('Sign in to Scan')
  await toggle.tap()
  await toggle.tap()
  await expect(picker).toContainText('Model list unavailable')
  await expect(picker.locator('select')).toBeHidden()
  await expect(toggle).toContainText('Server default')
  expect(catalogs).toBe(2)
})
